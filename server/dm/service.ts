// A message to someone who doesn't follow you starts a request: capped, link-free, with no read receipts, and
// declining it is silent. Messages are not end-to-end encrypted; staff reads are audited.
import { fail, HttpError } from "../http";
import * as Sentry from "@sentry/bun";
import { tr } from "../i18n";
import type { Locale } from "../../shared/i18n/core";
import { push } from "../realtime";
import { blockedEither, findById, hasBlocked, type User } from "../users/repo";
import { now } from "../util";
import { mailMessage } from "../notifications/email";
import { notify } from "../notifications/repo";
import { onProbation, PROBATION } from "../trust/service";
import * as repo from "./repo";
import { messageContext, searchPage } from "./search";
import { checkReaction, toggle } from "./reactions";
import { allows } from "../../shared/access";
import {
  unreadGroups,
  unreadGroupsFor,
  memberIds,
  sentSinceTx as groupSentSinceTx,
  type GroupRemoved,
} from "./groups.repo";
import type { Flag, Message, Thread, Tx } from "./repo";
import type {
  DmAccepted,
  DmCounts,
  DmDone,
  DmEvent,
  DmList,
  DmMessage,
  DmMute,
  DmPolicy,
  DmReacted,
  DmReaction,
  DmSent,
  DmThread,
  DmThreadPage,
  DmUnsent,
  DmUser,
  DmWith,
} from "../../shared/dm";

export const DM = {
  MAX_LENGTH: 2000,
  UNSEND_WINDOW: 15 * 60,
  REQUEST_CAP: 3,
  PER_MINUTE: 20,
  PER_DAY: 500,
  NEW_THREADS_PER_DAY: 15,
  COPIES: 4,
};

export const POLICIES = ["everyone", "requests", "following", "nobody"] as const satisfies readonly DmPolicy[];
const policyOf = (u: Pick<User, "dmPolicy">): DmPolicy => POLICIES.find((p) => p === u.dmPolicy) ?? "requests";

const emit = (userId: number, event: DmEvent) => push(userId, event);
const side = (t: Thread, userId: number): repo.Side => (t.userLo === userId ? "lo" : "hi");
const mutedFor = (t: Thread, userId: number) => (t.userLo === userId ? t.loMuted : t.hiMuted);
const otherId = (t: Thread, userId: number) => (t.userLo === userId ? t.userHi : t.userLo);
const notFound = (): never => fail(404, "conversationNotFound");

// Non-participants get the same 404 as for a thread that doesn't exist.
async function myThread(id: unknown, userId: number): Promise<Thread> {
  const t = await repo.threadFor(Number(id) || 0, userId);
  if (!t) return notFound();
  // a declined request no longer exists for the person who declined it
  if (t.status === "declined" && t.requesterId !== userId) return notFound();
  return t;
}

const hasLink = (s: string) =>
  /(https?:\/\/|www\.)\S|\b[a-z0-9-]+\.(com|net|org|io|ru|xyz|top|gg|me|co|link|app|ly)\b/i.test(s);

export function tidy(input: unknown): string {
  return String(input ?? "")
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F​-‏‪-‮⁠-⁤﻿]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function canPost(from: User): void {
  if (from.suspended) fail(403, "accountSuspendedFromPosting");
  if (from.dmMuted) fail(403, "messagingTurnedOffAccount");
}

type Recipient = Pick<User, "id" | "banned" | "dmPolicy">;

// Returns how a new thread would begin, or throws. `known` is whether `to` follows `from`.
export function opening(from: User, to: Recipient, blocked: boolean, known: boolean): "active" | "request" {
  if (from.id === to.id) fail(400, "cantMessageYourself");
  canPost(from);
  // one answer for every kind of refusal, so the sender can't tell whether they were blocked
  if (to.banned || blocked) fail(403, "cantMessageUser");
  if (allows(from, "staff.access")) return "active";
  const policy = policyOf(to);
  if (policy === "nobody" || (policy === "following" && !known)) fail(403, "cantMessageUser");
  return policy === "everyone" || known ? "active" : "request";
}

export const gate = async (from: User, to: User): Promise<"active" | "request"> => {
  const [blocked, known] = await Promise.all([blockedEither(from.id, to.id), repo.isFollowing(to.id, from.id)]);
  return opening(from, to, blocked, known);
};

type Allowed = { can: boolean; why: string; blocked: boolean; opens: "active" | "request" };

// `blocked` is only the sender's own block: they may know about that one, so the page can offer to undo it.
async function allowed(locale: Locale, from: User, to: User | null): Promise<Allowed> {
  if (!to) return { can: false, why: tr(locale, "errors.accountNoLongerExists"), blocked: false, opens: "active" };
  const blocked = await hasBlocked(from.id, to.id);
  return explainAllowed(locale, to.username, blocked, () => gate(from, to));
}

async function explainAllowed(
  locale: Locale,
  username: string,
  blocked: boolean,
  check: () => Allowed["opens"] | Promise<Allowed["opens"]>
): Promise<Allowed> {
  if (blocked) {
    return {
      can: false,
      why: tr(locale, "errors.youBlockedUser", { username }),
      blocked: true,
      opens: "active",
    };
  }
  try {
    return { can: true, why: "", blocked: false, opens: await check() };
  } catch (e) {
    if (e instanceof HttpError)
      return { can: false, why: tr(locale, `errors.${e.key}`, e.params), blocked: false, opens: "active" };
    throw e;
  }
}

// direct and group messages share one allowance
export const sentSinceTx = async (tx: Tx, userId: number, since: number): Promise<number> =>
  (await repo.sentSinceTx(tx, userId, since)) + (await groupSentSinceTx(tx, userId, since));

export function checkUnsend(m: { createdAt: number; deletedAt: number | null }): void {
  if (!m.deletedAt && now() - m.createdAt > DM.UNSEND_WINDOW) fail(403, "messagesOnlyUnsent15Minutes");
}

export async function dmLimits(from: User) {
  if (await onProbation(from)) {
    return {
      perMinute: PROBATION.DM_PER_MINUTE,
      perDay: PROBATION.DM_PER_DAY,
      newThreads: PROBATION.NEW_THREADS_PER_DAY,
      copies: PROBATION.COPIES,
    };
  }
  return { perMinute: DM.PER_MINUTE, perDay: DM.PER_DAY, newThreads: DM.NEW_THREADS_PER_DAY, copies: DM.COPIES };
}

type Limits = Awaited<ReturnType<typeof dmLimits>>;

// The refusal rolls the transaction back, so flags are collected here and written by the caller afterwards.
async function throttle(
  tx: Tx,
  from: User,
  body: string,
  startsThread: boolean,
  flags: Flag[],
  lim: Limits
): Promise<void> {
  const t = now();
  const flag = (kind: string, detail: string) => {
    flags.push({ userId: from.id, kind, detail, sample: body });
  };
  if ((await sentSinceTx(tx, from.id, t - 60)) >= lim.perMinute) {
    fail(429, "youreSendingMessagesTooQuickly");
  }
  if ((await sentSinceTx(tx, from.id, t - 86400)) >= lim.perDay) {
    flag("volume", `${lim.perDay} messages in a day`);
    fail(429, "youveReachedTodaysMessageLimit");
  }
  if (startsThread && !allows(from, "staff.access")) {
    const started = await repo.startedSinceTx(tx, from.id, t - 86400);
    if (started >= lim.newThreads) {
      flag("new-conversations", `${started} new conversations in a day`);
      fail(429, "youveStartedLotNewConversations");
    }
  }
  if (body.length >= 20 && !allows(from, "staff.access")) {
    const copies = await repo.copiesSinceTx(tx, from.id, t - 3600, body);
    if (copies >= lim.copies) {
      flag("copy-paste", `The same message to ${copies} people within an hour`);
      fail(429, "duplicateMessageBlocked");
    }
  }
}

type Shaped = Pick<Message, "id" | "senderId" | "body" | "createdAt" | "deletedAt">;
export const messageShape = (m: Shaped, reactions: DmReaction[] = []): DmMessage => ({
  id: m.id,
  from: m.senderId,
  body: m.deletedAt ? "" : m.body,
  at: m.createdAt,
  deleted: !!m.deletedAt,
  reactions: m.deletedAt ? [] : reactions,
});

type Parts = { user: DmUser; last: Message | null; unread: number; sent?: number };

function threadDto(t: Thread, userId: number, parts: Parts): DmThread {
  const mine = t.requesterId === userId;
  const pending = t.status !== "active";
  return {
    id: t.id,
    user: parts.user,
    // a declined request looks, to the person who sent it, exactly like one still waiting
    status: pending ? "request" : "active",
    incoming: pending && !mine,
    last: parts.last ? messageShape(parts.last) : null,
    at: t.lastAt,
    unread: parts.unread,
    muted: mutedFor(t, userId),
    seen: pending ? 0 : t.userLo === userId ? t.hiRead : t.loRead,
    left: pending && mine && parts.sent !== undefined ? Math.max(0, DM.REQUEST_CAP - parts.sent) : null,
  };
}

// Null when the other account is gone.
async function shapeAll(threads: Thread[], userId: number): Promise<DmThread[]> {
  if (!threads.length) return [];
  const ids = threads.map((t) => t.id);
  const outgoingRequestIds = threads.filter((t) => t.status !== "active" && t.requesterId === userId).map((t) => t.id);
  const [people, lasts, sentById] = await Promise.all([
    repo.people(threads.map((t) => otherId(t, userId))),
    repo.lastMessages(ids, userId),
    repo.sentByThread(outgoingRequestIds, userId),
  ]);
  const personById = new Map(people.map((p) => [p.id, p]));
  const lastById = new Map(lasts.map((m) => [m.threadId, m]));
  const out: DmThread[] = [];
  for (const t of threads) {
    const user = personById.get(otherId(t, userId));
    if (!user) continue;
    const sent = t.status !== "active" && t.requesterId === userId ? (sentById.get(t.id) ?? 0) : undefined;
    const unread = t.userLo === userId ? t.loUnread : t.hiUnread;
    out.push(threadDto(t, userId, { user, last: lastById.get(t.id) ?? null, unread, sent }));
  }
  return out;
}

const threadShape = async (t: Thread, userId: number): Promise<DmThread> =>
  (await shapeAll([t], userId))[0] ?? notFound();

export async function dmCounts(userId: number): Promise<DmCounts> {
  const [counts, groups] = await Promise.all([repo.unreadCounts(userId), unreadGroups(userId)]);
  return { ...counts, unread: counts.unread + groups };
}

export async function dmCountsFor(userIds: number[]): Promise<Map<number, DmCounts>> {
  const ids = [...new Set(userIds)];
  const out = new Map<number, DmCounts>(ids.map((id) => [id, { unread: 0, requests: 0 }]));
  if (!ids.length) return out;
  const [direct, groups] = await Promise.all([repo.unreadCountsFor(ids), unreadGroupsFor(ids)]);
  for (const id of ids) {
    const counts = direct.get(id) ?? { unread: 0, requests: 0 };
    out.set(id, { unread: counts.unread + (groups.get(id) ?? 0), requests: counts.requests });
  }
  return out;
}

export async function send(from: User, to: User, rawBody: unknown): Promise<DmSent> {
  const body = tidy(rawBody);
  if (!body) fail(400, "writeMessageFirst");
  if (body.length > DM.MAX_LENGTH) fail(400, "messageTooLong", { max: DM.MAX_LENGTH });
  const [opening, lim] = await Promise.all([gate(from, to), dmLimits(from)]);
  const flags: Flag[] = [];
  let out: { message: Message; thread: Thread; accepted: boolean; sent: number };
  try {
    out = await repo.atomically(async (tx) => {
      await repo.lockSender(tx, from.id);
      let t = await repo.threadOfTx(tx, from.id, to.id);
      let accepted = false;
      let sent = 0;
      const pendingMine = !!t && t.status !== "active" && t.requesterId === from.id;
      if (t && t.status !== "active" && !pendingMine) {
        // answering a request accepts it
        await repo.setStatusTx(tx, t.id, "active");
        t = { ...t, status: "active" };
        accepted = true;
      } else if (t && pendingMine && opening === "active" && t.status === "request") {
        // they followed the sender since the request was made
        await repo.setStatusTx(tx, t.id, "active");
        t = { ...t, status: "active" };
      } else if (t && pendingMine) {
        sent = await repo.sentInTx(tx, t.id, from.id);
        if (sent >= DM.REQUEST_CAP) fail(403, "waitReplyBeforeSendingMore");
      }
      if ((!t || t.status !== "active") && opening === "request" && hasLink(body)) {
        fail(400, "linksNeedAcceptedRequest");
      }
      await throttle(tx, from, body, !t, flags, lim);
      const at = now();
      const thread = t ?? (await repo.createThreadTx(tx, from.id, to.id, opening, at));
      const added = await repo.addMessageTx(tx, thread, from.id, body, at);
      return { ...added, accepted, sent };
    });
  } finally {
    for (const f of flags) await repo.raiseFlag(f, now());
  }
  const { thread, accepted, sent } = out;
  const message = messageShape(out.message);
  const [people, counts] = await Promise.all([repo.people([from.id, to.id]), dmCountsFor([from.id, to.id])]);
  const personById = new Map(people.map((p) => [p.id, p]));
  const senderThread = threadDto(thread, from.id, {
    user: personById.get(to.id) ?? notFound(),
    last: out.message,
    unread: 0,
    sent: sent + 1,
  });
  const recipientData =
    thread.status === "declined"
      ? null
      : {
          counts: counts.get(to.id)!,
          unread: thread.userLo === to.id ? thread.loUnread : thread.hiUnread,
        };
  // a declined request is delivered nowhere
  if (recipientData) {
    emit(to.id, {
      t: "dm",
      thread: threadDto(thread, to.id, {
        user: personById.get(from.id) ?? notFound(),
        last: out.message,
        unread: recipientData.unread,
      }),
      message,
      counts: recipientData.counts,
    });
    if (!mutedFor(thread, to.id)) void mailMessage(to, from.username, thread.id, thread.status === "request", body);
    void notify(to.id, "message", from.id, { link: `/messages/${thread.id}` }).catch((error) =>
      Sentry.captureException(error, { extra: { threadId: thread.id, messageId: out.message.id } })
    );
  }
  emit(from.id, { t: "dm", thread: senderThread, message, counts: counts.get(from.id)!, accepted });
  return { message, thread: senderThread };
}

async function removeMessage(messageId: number, byUserId: number): Promise<void> {
  const removed = await repo.softDeleteTx(repo.connection, messageId, byUserId, now());
  if (removed) await announceRemoved([removed]);
}

export const removeMessageTx = (tx: Tx, messageId: number, byUserId: number): Promise<repo.Removed | null> =>
  repo.softDeleteTx(tx, messageId, byUserId, now());

type RemovedEvent =
  | { t: "dm-group-deleted"; groupId: number; id: number }
  | { t: "dm-deleted"; threadId: number; id: number };

export async function announceRemoved(removed: readonly (repo.Removed | GroupRemoved | null)[]): Promise<void> {
  const events: { uid: number; event: RemovedEvent }[] = [];
  for (const m of removed) {
    if (!m) continue;
    if ("groupId" in m) {
      for (const uid of await memberIds(m.groupId)) {
        events.push({ uid, event: { t: "dm-group-deleted", groupId: m.groupId, id: m.id } });
      }
    } else {
      for (const uid of [m.userLo, m.userHi]) {
        events.push({ uid, event: { t: "dm-deleted", threadId: m.threadId, id: m.id } });
      }
    }
  }
  if (!events.length) return;
  const counts = await dmCountsFor(events.map(({ uid }) => uid));
  for (const { uid, event } of events) emit(uid, { ...event, counts: counts.get(uid)! });
}

export async function list(
  me: User,
  box: "inbox" | "requests",
  before: number,
  limit: number
): Promise<Omit<DmList, "groups" | "more">> {
  const [threads, counts] = await Promise.all([repo.listThreads(me.id, box, before, limit), dmCounts(me.id)]);
  const items = await shapeAll(threads, me.id);
  return { items, counts, policy: policyOf(me) };
}

// A first message to a stranger needs the robot check.
export async function firstContact(from: User, to: User, thread?: repo.Thread | null): Promise<boolean> {
  if (allows(from, "staff.access") || from.id === to.id) return false;
  if (thread === undefined ? await repo.threadOf(from.id, to.id) : thread) return false;
  return !(await repo.isFollowing(to.id, from.id));
}

export async function withUser(locale: Locale, me: User, to: User): Promise<DmWith> {
  const t = await repo.threadOf(me.id, to.id);
  const visible = t && !(t.status === "declined" && t.requesterId !== me.id) ? t : null;
  const { can, why, blocked, opens } = await allowed(locale, me, to);
  return {
    user: (await repo.person(to.id)) ?? fail(404, "userNotFound"),
    threadId: visible?.id ?? null,
    can,
    why,
    blocked,
    request: !visible && opens === "request",
    human: await firstContact(me, to, t),
  };
}

// Links open once a conversation is accepted, including ones sent while it was a request.
export async function sharesLink(me: User, threadId: unknown, url: string): Promise<boolean> {
  const t = await myThread(threadId, me.id);
  if (t.status !== "active") return false;
  return repo.mentions(t.id, side(t, me.id) === "lo" ? t.loCleared : t.hiCleared, url);
}

export async function search(me: User, threadId: unknown, query: string, before: number) {
  const t = await myThread(threadId, me.id);
  const cleared = side(t, me.id) === "lo" ? t.loCleared : t.hiCleared;
  return searchPage(query, (pattern, limit) => repo.searchMessages(t.id, cleared, before, pattern, limit));
}

export async function context(me: User, threadId: unknown, anchor: number) {
  const t = await myThread(threadId, me.id);
  const cleared = side(t, me.id) === "lo" ? t.loCleared : t.hiCleared;
  const result = await messageContext(anchor, (...args) => repo.messagesBetween(t.id, ...args), cleared);
  return { ...result, messages: result.messages.map((m) => messageShape(m, m.reactions)) };
}

export async function page(locale: Locale, me: User, threadId: unknown, before: number): Promise<DmThreadPage> {
  const t = await myThread(threadId, me.id);
  const cleared = side(t, me.id) === "lo" ? t.loCleared : t.hiCleared;
  const [rows, peer, counts, latest] = await Promise.all([
    repo.messagesBetween(t.id, cleared, before, 51),
    repo.pagePeer(me.id, otherId(t, me.id)),
    repo.pageCounts(t, me.id),
    repo.latestOutsidePage(t.id, cleared, before),
  ]);
  if (!peer) return notFound();
  const shown = rows
    .slice(0, 50)
    .reverse()
    .map((m) => messageShape(m, m.reactions));
  const { user, banned, dmPolicy, blockedByPeer, known } = peer;
  const { can, why, blocked } = await explainAllowed(locale, user.username, peer.blocked, () =>
    opening(me, { id: user.id, banned, dmPolicy }, blockedByPeer, known)
  );
  const thread = threadDto(t, me.id, {
    user,
    last: latest ?? rows[0] ?? null,
    unread: counts?.unread ?? 0,
    sent: counts?.sent ?? 0,
  });
  return {
    thread,
    messages: shown,
    more: rows.length > 50,
    can,
    why,
    blocked,
    max: DM.MAX_LENGTH,
    unsendFor: DM.UNSEND_WINDOW,
  };
}

export async function sendToThread(me: User, threadId: unknown, body: unknown): Promise<DmSent> {
  const t = await myThread(threadId, me.id);
  const to = (await findById(otherId(t, me.id))) ?? fail(404, "accountNoLongerExists");
  return send(me, to, body);
}

export async function read(me: User, threadId: unknown, upTo: unknown): Promise<DmDone> {
  const t = await myThread(threadId, me.id);
  const s = side(t, me.id);
  // only as far as the browser has shown: a message that lands meanwhile stays unread
  const top = Math.min(repo.seenUpTo(upTo), await repo.topMessageId(t.id));
  const read = await repo.markRead(t.id, s, top);
  const counts = await dmCounts(me.id);
  if (read !== null && read > (s === "lo" ? t.loRead : t.hiRead)) {
    // no read receipts for requests
    if (t.status === "active") emit(otherId(t, me.id), { t: "dm-read", threadId: t.id, seen: read });
    emit(me.id, { t: "dm-counts", counts });
  }
  return { ok: true, counts };
}

export async function announceMute(userId: number, kind: DmMute["kind"], id: number, muted: boolean): Promise<DmMute> {
  const event: DmMute = { t: "dm-mute", kind, id, muted, counts: await dmCounts(userId) };
  emit(userId, event);
  return event;
}

export async function mute(me: User, threadId: unknown, muted: unknown): Promise<DmMute> {
  if (typeof muted !== "boolean") return fail(400, "invalidBoolean");
  const id = Number(threadId);
  if (!Number.isSafeInteger(id) || id <= 0 || id >= 2 ** 31) return notFound();
  const t = await myThread(id, me.id);
  if (!(await repo.setMuted(t.id, me.id, side(t, me.id), muted))) return notFound();
  return announceMute(me.id, "thread", t.id, muted);
}

export async function accept(me: User, threadId: unknown): Promise<DmAccepted> {
  let t = await myThread(threadId, me.id);
  if (t.status === "request" && t.requesterId !== me.id) {
    await repo.setStatus(t.id, "active");
    t = { ...t, status: "active" };
    emit(t.requesterId, { t: "dm-thread", thread: await threadShape(t, t.requesterId) });
  }
  return { thread: await threadShape(t, me.id), counts: await dmCounts(me.id) };
}

export async function decline(me: User, threadId: unknown): Promise<DmDone> {
  const t = await myThread(threadId, me.id);
  if (t.status !== "request" || t.requesterId === me.id) fail(400, "isntPendingRequest");
  await repo.setStatus(t.id, "declined");
  return { ok: true, counts: await dmCounts(me.id) };
}

export async function clear(me: User, threadId: unknown): Promise<DmDone> {
  const t = await myThread(threadId, me.id);
  await repo.clearFor(t.id, side(t, me.id), await repo.topMessageId(t.id));
  return { ok: true, counts: await dmCounts(me.id) };
}

export async function unsend(me: User, messageId: unknown): Promise<DmUnsent> {
  const m = (await repo.ownMessage(Number(messageId) || 0, me.id)) ?? fail(404, "messageNotFound");
  await myThread(m.threadId, me.id);
  checkUnsend(m);
  await removeMessage(m.id, me.id);
  return { ok: true };
}

// Reactions are only for accepted conversations, so reacting can't reveal that a request was seen.
export async function react(me: User, messageId: unknown, emoji: unknown): Promise<DmReacted> {
  const m = (await repo.findMessage(Number(messageId) || 0)) ?? fail(404, "messageNotFound");
  const t = await myThread(m.threadId, me.id);
  const cleared = side(t, me.id) === "lo" ? t.loCleared : t.hiCleared;
  if (m.id <= cleared) fail(404, "messageNotFound");
  canPost(me);
  const closed = t.status !== "active" || m.deletedAt || (await blockedEither(t.userLo, t.userHi));
  if (closed) fail(403, "cantReactMessage");
  const reactions = await toggle("dm", m.id, me.id, await checkReaction(me.id, emoji));
  for (const uid of [t.userLo, t.userHi]) emit(uid, { t: "dm-react", threadId: t.id, id: m.id, reactions });
  return { reactions };
}

// Typing indicators are only relayed inside an accepted conversation.
export async function relayTyping(userId: number, threadId: number): Promise<void> {
  const t = await repo.activeThreadFor(threadId, userId);
  if (!t || (await blockedEither(t.userLo, t.userHi))) return;
  emit(otherId(t, userId), { t: "dm-typing", threadId: t.id });
}
