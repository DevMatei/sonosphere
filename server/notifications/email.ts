import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, lte, notInArray, notLike, or } from "drizzle-orm";
import { db, transact } from "../db/client";
import { notifications, users } from "../db/schema";
import { unreadSince } from "../dm/repo";
import { unreadSince as groupUnreadSince } from "../dm/groups.repo";
import { attempt, refund } from "../kv";
import { enqueue, send, SITE_URL, wakeDelivery } from "../mail";
import { digestMail, noticeMail, type NoticeLine } from "../mail/templates";
import { findById, type User } from "../users/repo";
import { tr, userLocale, type ServerKey } from "../i18n";
import { now } from "../util";
import * as Sentry from "@sentry/bun";
import type { EmailKind } from "../../shared/notifications";

const userPage = (name: string) => `${SITE_URL}/user/${encodeURIComponent(name)}`;
const str = (v: unknown) => (typeof v === "string" ? v : "");
const muted = (u: User) => new Set(u.emailMuted.split(",").filter(Boolean));
const reachable = (u: User) => !!u.emailVerifiedAt && !u.banned && !u.email.endsWith(".invalid");
const wantsNow = (u: User, kind: EmailKind) => reachable(u) && u.emailNotify === "instant" && !muted(u).has(kind);

function ownerId(data: Record<string, unknown>): number | null {
  const id = Number(data.ownerId);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** The current name of the wall's or journal's owner a reply was posted under, if it names one. */
async function ownerOf(data: Record<string, unknown>): Promise<string | null> {
  const id = ownerId(data);
  return id === null ? null : ((await findById(id))?.username ?? null);
}

async function ownerNames(rows: Record<string, unknown>[]): Promise<Map<number, string>> {
  const ids = [...new Set(rows.map(ownerId).filter((id): id is number => id !== null))];
  if (!ids.length) return new Map();
  const found = await db.select({ id: users.id, username: users.username }).from(users).where(inArray(users.id, ids));
  return new Map(found.map((u) => [u.id, u.username]));
}

function describe(
  to: User,
  type: string,
  actor: string | null,
  data: Record<string, unknown>,
  owner: string | null
): (NoticeLine & { button: string }) | null {
  const locale = userLocale(to);
  const quote = str(data.body) || undefined;
  const title = str(data.title);
  const said = (named: ServerKey, anonymous: ServerKey) =>
    actor === null ? tr(locale, anonymous, { title }) : tr(locale, named, { who: actor, title });
  if (type === "follow") {
    return {
      line: said("mail.followed", "mail.followedBySomeone"),
      url: userPage(actor ?? to.username),
      button: tr(locale, "mail.seeProfile"),
    };
  }
  if (type === "shout" && str(data.link)) {
    return {
      line: said("mail.pageReply", "mail.pageReplyBySomeone"),
      quote,
      url: SITE_URL + str(data.link),
      button: tr(locale, "mail.seeComment"),
    };
  }
  if (type === "shout") {
    return {
      line: data.reply
        ? said("mail.wallReply", "mail.wallReplyBySomeone")
        : said("mail.wallPost", "mail.wallPostBySomeone"),
      quote,
      url: `${userPage(owner || str(data.wallUsername) || to.username)}/wall`,
      button: tr(locale, "mail.seeWall"),
    };
  }
  if (type === "comment") {
    const url = `${userPage(owner || str(data.journalUsername) || to.username)}/journal/${Number(data.journalId)}`;
    const line = title
      ? said("mail.commented", "mail.commentedBySomeone")
      : said("mail.commentedOnJournal", "mail.commentedOnJournalBySomeone");
    return { line, quote, url, button: tr(locale, "mail.seeComment") };
  }
  return null;
}

// a mail that never reached the outbox does not use up the allowance
const giveBack = (slot: string) => async (e: unknown) => {
  await refund(slot);
  throw e;
};

export async function mailNotice(
  userId: number,
  type: string,
  actorId: number,
  data: Record<string, unknown>
): Promise<void> {
  try {
    const to = await findById(userId);
    if (!to || !wantsNow(to, type as EmailKind)) return;
    const actor = await findById(actorId);
    const n = describe(to, type, actor?.username ?? null, data, await ownerOf(data));
    // at most 10 an hour; anything past that still shows in the inbox
    const slot = `mail-notice:${userId}`;
    if (n && (await attempt(slot, 10, 3600_000)))
      await send(noticeMail(userLocale(to), to.email, n)).catch(giveBack(slot));
  } catch (e) {
    console.error("notification mail:", e);
    Sentry.captureException(e);
  }
}

// At most once an hour per conversation.
export async function mailMessage(
  to: User,
  from: string,
  threadId: number | string,
  request: boolean,
  body: string
): Promise<void> {
  try {
    if (!wantsNow(to, "message")) return;
    const slot = `mail-dm:${to.id}:${threadId}`;
    if (!(await attempt(slot, 1, 3600_000))) return;
    const locale = userLocale(to);
    const quote = body.length > 200 ? `${body.slice(0, 200)}…` : body;
    const notice = request
      ? {
          line: tr(locale, "mail.messageRequest", { from }),
          url: `${SITE_URL}/messages/requests`,
          button: tr(locale, "mail.seeRequest"),
        }
      : {
          line: tr(locale, "mail.messageSent", { from }),
          quote,
          url: `${SITE_URL}/messages`,
          button: tr(locale, "mail.readIt"),
        };
    await send(noticeMail(locale, to.email, notice)).catch(giveBack(slot));
  } catch (e) {
    console.error("message mail:", e);
    Sentry.captureException(e);
  }
}

const PERIOD = { daily: 86400, weekly: 7 * 86400 };
const MAX_LINES = 25;
const DIGEST_WORKERS = 4;

async function inParallel(n: number, jobs: (() => Promise<void>)[]) {
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) await jobs[next++]!();
  };
  await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, worker));
}

export async function sendDigests(): Promise<void> {
  const t = now();
  const isDue = or(
    isNull(users.digestAt),
    and(eq(users.emailNotify, "daily"), lte(users.digestAt, t - PERIOD.daily)),
    and(eq(users.emailNotify, "weekly"), lte(users.digestAt, t - PERIOD.weekly))
  );
  const due = await db
    .select()
    .from(users)
    .where(
      and(
        inArray(users.emailNotify, ["daily", "weekly"]),
        isNotNull(users.emailVerifiedAt),
        eq(users.banned, false),
        notLike(users.email, "%.invalid"),
        isDue
      )
    )
    .orderBy(asc(users.digestAt))
    .limit(200);
  await inParallel(
    DIGEST_WORKERS,
    due.map((u) => () => digestUser(u, t))
  );
}

async function digestUser(u: User, t: number): Promise<void> {
  const since = u.digestAt;
  try {
    // First pass after picking a digest: start counting from now.
    const mail = since === null ? null : await buildDigest(u, since, t);
    const queued = await transact(async (tx) => {
      const [claimed] = await tx
        .update(users)
        .set({ digestAt: t })
        .where(and(eq(users.id, u.id), since === null ? isNull(users.digestAt) : eq(users.digestAt, since)))
        .returning({ id: users.id });
      if (!claimed || !mail) return false;
      await enqueue(tx, mail);
      return true;
    });
    if (queued) wakeDelivery();
  } catch (e) {
    console.error(`digest (user ${u.id}):`, e);
    Sentry.captureException(e);
  }
}

async function buildDigest(u: User, since: number, until: number) {
  const locale = userLocale(u);
  const off = [...muted(u)];
  const unread = and(
    eq(notifications.userId, u.id),
    gt(notifications.createdAt, since),
    lte(notifications.createdAt, until),
    eq(notifications.read, false),
    off.length ? notInArray(notifications.type, off) : undefined
  );
  const rows = await db
    .select({ type: notifications.type, data: notifications.data, actor: users.username })
    .from(notifications)
    .leftJoin(users, eq(users.id, notifications.actorId))
    .where(unread)
    .orderBy(desc(notifications.createdAt))
    .limit(200);
  // only the newest rows are read, but the rest still count towards "more"
  const [all] = await db.select({ n: count() }).from(notifications).where(unread);
  const unlisted = Math.max(0, (all?.n ?? 0) - rows.length);
  const parsed = rows.map((r) => ({ ...r, data: JSON.parse(r.data) as Record<string, unknown> }));
  const owners = await ownerNames(parsed.map((r) => r.data));
  const described = parsed.map((r) => {
    const id = ownerId(r.data);
    return describe(u, r.type, r.actor, r.data, id === null ? null : (owners.get(id) ?? null));
  });
  const lines = described.filter((x) => x !== null);
  if (!off.includes("message")) {
    const direct = await unreadSince(u.id, since);
    const group = await groupUnreadSince(u.id, since);
    const dm = { messages: direct.messages + group.messages, people: direct.people + group.people };
    if (dm.messages) {
      const people = tr(locale, "mail.digestPeople", { count: dm.people });
      const line = tr(locale, "mail.digestMessages", { count: dm.messages, people });
      lines.unshift({ line, url: `${SITE_URL}/messages`, button: "" });
    }
  }
  if (!lines.length) return;
  const more = Math.max(0, lines.length - MAX_LINES) + unlisted;
  return digestMail(locale, u.email, u.username, u.emailNotify === "weekly", lines.slice(0, MAX_LINES), more);
}
