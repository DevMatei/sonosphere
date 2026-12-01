import { and, asc, count, desc, eq, gt, isNotNull, isNull, lte, ne, notInArray, notLike, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, transact } from "../db/client";
import { notifications, users } from "../db/schema";
import { unreadSinceFor, type UnreadMessageCounts } from "../dm/repo";
import { attempt, refund } from "../kv";
import { enqueue, send, SITE_URL } from "../mail";
import { digestMail, noticeMail, type NoticeLine } from "../mail/templates";
import { findById, type User } from "../users/repo";
import { tr, userLocale, type ServerKey } from "../i18n";
import { now } from "../util";
import * as Sentry from "@sentry/bun";
import { logger } from "../../shared/log";
import type { EmailKind } from "../../shared/notifications";
import { shoutLink } from "../../shared/notification-links";
import { EVENT_CHANGE, eventNoticeDetails, eventNoticePath, type EventNotice } from "../../shared/event-notifications";

const log = logger("notifications-email");

const userPage = (name: string) => `${SITE_URL}/user/${encodeURIComponent(name)}`;
const str = (v: unknown) => (typeof v === "string" ? v : "");
const muted = (u: User) => new Set(u.emailMuted.split(",").filter(Boolean));
const reachable = (u: User) => !!u.emailVerifiedAt && !u.banned && !u.email.endsWith(".invalid");
const wantsNow = (u: User, kind: EmailKind) => reachable(u) && u.emailNotify === "instant" && !muted(u).has(kind);

const owners = alias(users, "owners");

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
  if (type === EVENT_CHANGE) {
    const change = data as EventNotice;
    const { schedule, location } = eventNoticeDetails(change, locale);
    const unknown = tr(locale, "mail.eventLocationUnknown");
    const details = [
      schedule && tr(locale, "mail.eventScheduleChange", { before: schedule[0], after: schedule[1] }),
      location &&
        tr(locale, "mail.eventLocationChange", { before: location[0] || unknown, after: location[1] || unknown }),
    ]
      .filter(Boolean)
      .join(" ");
    return {
      line: tr(locale, change.cancelled ? "mail.eventCancelled" : "mail.eventChanged", { title }),
      detail: details || undefined,
      url: SITE_URL + eventNoticePath(change),
      button: tr(locale, change.cancelled ? "mail.seeEvents" : "mail.seeEvent"),
    };
  }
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
      url: SITE_URL + shoutLink(str(data.link), data.shoutId),
      button: tr(locale, "mail.seeComment"),
    };
  }
  if (type === "shout") {
    return {
      line: data.reply
        ? said("mail.wallReply", "mail.wallReplyBySomeone")
        : said("mail.wallPost", "mail.wallPostBySomeone"),
      quote,
      url: shoutLink(`${userPage(owner || str(data.wallUsername) || to.username)}/wall`, data.shoutId),
      button: tr(locale, "mail.seeWall"),
    };
  }
  if (type === "comment") {
    const url = `${userPage(owner || str(data.journalUsername) || to.username)}/journal/${Number(data.journalId)}`;
    const line = title
      ? said("mail.commented", "mail.commentedBySomeone")
      : said("mail.commentedOnJournal", "mail.commentedOnJournalBySomeone");
    return { line, quote, url: shoutLink(url, data.shoutId), button: tr(locale, "mail.seeComment") };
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
  actor: string | null,
  owner: string | null,
  data: Record<string, unknown>
): Promise<void> {
  try {
    const to = await findById(userId);
    if (!to || !wantsNow(to, type as EmailKind)) return;
    const n = describe(to, type, actor, data, owner);
    // at most 10 an hour; anything past that still shows in the inbox
    const slot = `mail-notice:${userId}`;
    if (n && (await attempt(slot, 10, 3600_000)))
      await send(noticeMail(userLocale(to), to.email, n)).catch(giveBack(slot));
  } catch (e) {
    log.error("Notification mail failed", { userId, type, error: e });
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
    log.error("Message mail failed", { userId: to.id, threadId, error: e });
    Sentry.captureException(e);
  }
}

const PERIOD = { daily: 86400, weekly: 7 * 86400 };
const MAX_LINES = 25;
const DIGEST_CONCURRENCY = 4;
const DIGEST_BUDGET_MS = 20_000;

export async function sendDigests(): Promise<void> {
  const deadline = performance.now() + DIGEST_BUDGET_MS;
  const t = now();
  const due = (kind: "daily" | "weekly", period: number) =>
    db
      .select()
      .from(users)
      .where(
        and(
          eq(users.emailNotify, kind),
          isNotNull(users.emailVerifiedAt),
          eq(users.banned, false),
          notLike(users.email, "%.invalid"),
          or(isNull(users.digestAt), lte(users.digestAt, t - period))
        )
      )
      .orderBy(asc(users.digestAt), asc(users.id))
      .limit(200);
  const [daily, weekly] = await Promise.all([due("daily", PERIOD.daily), due("weekly", PERIOD.weekly)]);
  const dueAt = (u: User) => u.digestAt ?? Number.MAX_SAFE_INTEGER;
  const dueUsers = [...daily, ...weekly].sort((a, b) => dueAt(a) - dueAt(b) || a.id - b.id).slice(0, 200);
  const messageRecipients = dueUsers.flatMap((u) =>
    u.digestAt !== null && !muted(u).has("message") ? [{ id: u.id, since: u.digestAt }] : []
  );
  const dm = await unreadSinceFor(messageRecipients).catch((e) => {
    log.error("Digest message lookup failed", { error: e });
    Sentry.captureException(e);
    return null;
  });
  const retry = dm === null ? new Set(messageRecipients.map((u) => u.id)) : undefined;
  const pending = dueUsers.values();
  const work = async () => {
    // Finish in-flight digests, but leave unstarted users due for the next run.
    while (performance.now() < deadline) {
      const next = pending.next();
      if (next.done) return;
      const u = next.value;
      if (retry?.has(u.id)) continue;
      await queueDigest(u, t, dm?.get(u.id));
    }
  };
  await Promise.all(Array.from({ length: DIGEST_CONCURRENCY }, work));
}

async function queueDigest(u: User, until: number, dm: UnreadMessageCounts | undefined): Promise<void> {
  const since = u.digestAt;
  try {
    // First pass after picking a digest: start counting from now.
    const mail = since === null ? null : await buildDigest(u, since, until, dm);
    await transact(async (tx) => {
      const [claimed] = await tx
        .update(users)
        .set({ digestAt: until })
        .where(and(eq(users.id, u.id), since === null ? isNull(users.digestAt) : eq(users.digestAt, since)))
        .returning({ id: users.id });
      if (claimed && mail) await enqueue(tx, mail);
    });
  } catch (e) {
    log.error("Digest failed", { userId: u.id, error: e });
    Sentry.captureException(e);
  }
}

async function buildDigest(u: User, since: number, until: number, dm: UnreadMessageCounts | undefined) {
  const locale = userLocale(u);
  const off = [...muted(u)];
  const unread = and(
    eq(notifications.userId, u.id),
    ne(notifications.type, "message"),
    gt(notifications.createdAt, since),
    lte(notifications.createdAt, until),
    eq(notifications.read, false),
    off.length ? notInArray(notifications.type, off) : undefined
  );
  const rows = await db
    .select({ type: notifications.type, data: notifications.data, actor: users.username, owner: owners.username })
    .from(notifications)
    .leftJoin(users, eq(users.id, notifications.actorId))
    .leftJoin(owners, eq(owners.id, notifications.ownerId))
    .where(unread)
    .orderBy(desc(notifications.createdAt))
    .limit(200);
  // only the newest rows are read, but the rest still count towards "more"
  const [all] = await db.select({ n: count() }).from(notifications).where(unread);
  const unlisted = Math.max(0, (all?.n ?? 0) - rows.length);
  const described = rows.map(({ type, actor, data, owner }) =>
    describe(u, type, actor, JSON.parse(data) as Record<string, unknown>, owner)
  );
  const lines = described.filter((x) => x !== null);
  if (dm?.messages) {
    const people = tr(locale, "mail.digestPeople", { count: dm.people });
    const line = tr(locale, "mail.digestMessages", { count: dm.messages, people });
    lines.unshift({ line, url: `${SITE_URL}/messages`, button: "" });
  }
  if (!lines.length) return;
  const more = Math.max(0, lines.length - MAX_LINES) + unlisted;
  return digestMail(locale, u.email, u.username, u.emailNotify === "weekly", lines.slice(0, MAX_LINES), more);
}
