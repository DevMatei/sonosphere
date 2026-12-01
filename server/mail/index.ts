import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { asc, eq, lte } from "drizzle-orm";
import nodemailer from "nodemailer";
import { db, transact, type Tx } from "../db/client";
import { mailLog, outbox } from "../db/schema";
import { bump, exclusive, reserveCounters } from "../kv";
import { now, rid } from "../util";
import * as Sentry from "@sentry/bun";
import { logger } from "../../shared/log";

const log = logger("mail");
const env = process.env;
export const SITE_URL = (env.SITE_URL || `http://localhost:${env.PORT || 3000}`).replace(/\/+$/, "");
const FROM = env.MAIL_FROM || "Sonosphere <no-reply@localhost>";
const DAILY = Number(env.MAIL_DAILY_LIMIT) > 0 ? Math.floor(Number(env.MAIL_DAILY_LIMIT)) : null;

function smtpConfig() {
  if (env.SMTP_URL) return { url: env.SMTP_URL };
  if (!env.SMTP_HOST) return null;
  return {
    host: env.SMTP_HOST,
    port: Number(env.SMTP_PORT) || 587,
    secure: env.SMTP_SECURE === "true" || env.SMTP_PORT === "465",
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS || "" } : undefined,
  };
}

const smtp = smtpConfig();
const CONCURRENCY = smtp ? 4 : 1;
const QUOTA_TTL = 26 * 3600_000;
const createTransport = () =>
  smtp
    ? nodemailer.createTransport({
        ...smtp,
        pool: true,
        maxConnections: CONCURRENCY,
        maxRequeues: 0,
        // the EHLO name; otherwise it would be this machine's host name
        name: new URL(SITE_URL).hostname,
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 30_000,
      })
    : nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" });
type Transport = ReturnType<typeof createTransport>;
const DEV_DIR = join(env.DATA_DIR || "data", "mail");

type Message = { to: string; subject: string; text: string; html: string };
export type Mail = Message & { token: string };

export async function enqueueMany(tx: Tx, messages: Mail[]): Promise<void> {
  if (!messages.length) return;
  const at = now();
  await tx.insert(outbox).values(messages.map((m) => ({ ...m, nextAt: at, createdAt: at })));
  await tx.insert(mailLog).values(messages.map(({ token, to, subject }) => ({ token, to, subject, queuedAt: at })));
}

export function enqueue(tx: Tx, message: Mail): Promise<void> {
  return enqueueMany(tx, [message]);
}

export async function send(mail: Mail): Promise<void> {
  await transact((tx) => enqueue(tx, mail));
  wakeDelivery();
}

let delivery: Promise<void> | undefined;
let deliveryRequested = false;

export function wakeDelivery(): void {
  if (deliveryRequested) return;
  deliveryRequested = true;
  if (delivery) return;
  queueMicrotask(() => {
    deliver().catch((e) => {
      log.error("Mail delivery failed", { error: e });
      Sentry.captureException(e);
    });
  });
}

// seconds between tries; after the last one the message is dropped
const RETRY = [60, 300, 900, 3600, 3 * 3600, 6 * 3600, 12 * 3600];
const day = () => new Date().toISOString().slice(0, 10);

// Composed here rather than by nodemailer, whose composer stamps X-Mailer, its name in part boundaries and its own Message-ID style.
const DOMAIN = (/@([^>\s]+)>?\s*$/.exec(FROM)?.[1] || new URL(SITE_URL).hostname).toLowerCase();
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n");
const word = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`);
const addressOf = (s: string) => /<([^>]+)>/.exec(s)?.[1] ?? s.trim();
const named = (s: string) => {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(s);
  return m && m[1] ? `${word(m[1])} <${m[2]}>` : s.trim();
};

function compose(m: Message & { messageId?: string | null }): string {
  const boundary = rid(14);
  const part = (type: string, body: string) =>
    [`--${boundary}`, `Content-Type: ${type}; charset=utf-8`, "Content-Transfer-Encoding: base64", "", b64(body)].join(
      "\r\n"
    );
  return [
    `From: ${named(FROM)}`,
    `To: ${m.to}`,
    `Subject: ${word(m.subject)}`,
    `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: ${m.messageId?.startsWith("<") ? m.messageId : `<${m.messageId || rid(16)}@${DOMAIN}>`}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    part("text/plain", m.text),
    part("text/html", m.html),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

async function sendOne(transport: Transport, m: Message & { messageId: string }): Promise<void> {
  const info = await transport.sendMail({ envelope: { from: addressOf(FROM), to: [m.to] }, raw: compose(m) });
  if (smtp) return;
  await mkdir(DEV_DIR, { recursive: true });
  const file = join(DEV_DIR, `${Date.now()}-${m.to.replace(/[^a-z0-9@.-]/gi, "_")}.eml`);
  await Bun.write(file, (info as unknown as { message: Buffer }).message);
  log.info("Mail not sent, no SMTP set", { subject: m.subject, to: m.to, file });
}

async function holdUntilTomorrow() {
  const t = new Date();
  t.setUTCHours(24, 5, 0, 0);
  await db
    .update(outbox)
    .set({ nextAt: Math.floor(t.getTime() / 1000) })
    .where(lte(outbox.nextAt, now()));
  log.warn("Mail daily limit reached, holding the rest until tomorrow");
}

async function deliverOne(transport: Transport, row: typeof outbox.$inferSelect, counter: string) {
  try {
    await sendOne(transport, row);
  } catch (e) {
    if (DAILY !== null) await bump(counter, -1, QUOTA_TTL);
    const msg = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    const gap = RETRY[row.attempts];
    Sentry.captureException(e);
    if (gap === undefined) {
      log.error("Giving up on mail after retries", { subject: row.subject, attempts: row.attempts + 1, error: msg });
      await db.delete(outbox).where(eq(outbox.id, row.id));
    } else {
      log.warn("Mail failed, will retry", {
        subject: row.subject,
        attempt: row.attempts + 1,
        retryIn: gap,
        error: msg,
      });
      await db
        .update(outbox)
        .set({ attempts: row.attempts + 1, nextAt: now() + gap, error: msg })
        .where(eq(outbox.id, row.id));
    }
    return;
  }
  // Past this point SMTP has the message; a database failure must not schedule another try.
  await transact(async (tx) => {
    await tx.delete(outbox).where(eq(outbox.id, row.id));
    const at = now();
    if (row.token) await tx.update(mailLog).set({ sentAt: at, deliveredAt: at }).where(eq(mailLog.token, row.token));
  });
}

export function deliver(): Promise<void> {
  return (delivery ??= drainRequestedMail());
}

async function drainRequestedMail(): Promise<void> {
  try {
    do {
      deliveryRequested = false;
      await drainOutbox();
    } while (deliveryRequested);
  } finally {
    delivery = undefined;
    deliveryRequested = false;
  }
}

async function drainOutbox(): Promise<void> {
  await exclusive("mail", 5 * 60_000, async () => {
    let transport: Transport | undefined;
    try {
      for (;;) {
        const due = await db.select().from(outbox).where(lte(outbox.nextAt, now())).orderBy(asc(outbox.id)).limit(20);
        if (!due.length) return;
        for (let offset = 0; offset < due.length; ) {
          const batch = due.slice(offset, offset + CONCURRENCY);
          const counter = `mail:${day()}`;
          const [reserved] =
            DAILY === null
              ? [batch.length]
              : await reserveCounters([{ key: counter, limit: DAILY, ttlMs: QUOTA_TTL }], batch.length);
          if (!reserved) return await holdUntilTomorrow();

          const sender = (transport ??= createTransport());
          // Keep the lease until all in-flight sends and their database writes settle.
          const results = await Promise.allSettled(
            batch.slice(0, reserved).map((row) => deliverOne(sender, row, counter))
          );
          for (const result of results) {
            if (result.status === "rejected") throw result.reason;
          }
          offset += reserved;
        }
      }
    } finally {
      if (smtp) transport?.close();
    }
  });
}
