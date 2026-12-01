import {
  and,
  arrayContains,
  asc,
  between,
  count,
  countDistinct,
  desc,
  eq,
  exists,
  getTableColumns,
  gt,
  ilike,
  inArray,
  isNull,
  lt,
  lte,
  max,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, transact, type Conn, type Tx } from "../db/client";
import {
  blocks,
  dmFlags,
  dmGroupMembers,
  dmGroupMessages,
  dmMessages,
  dmReactions,
  dmThreads,
  follows,
  users,
} from "../db/schema";
import { first } from "../util";
import type { DmCounts, DmReaction, DmUser, ReportedMessage } from "../../shared/dm";
import { appearanceCols, styleCols, withCosmetics } from "../users/appearance";

export type Thread = typeof dmThreads.$inferSelect;
export type Message = typeof dmMessages.$inferSelect;
export type { Tx };
export type Side = "lo" | "hi";
export type Flag = { userId: number; kind: string; detail: string; sample: string };

export const connection: Conn = db;
export const atomically = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => transact(fn);

// Direct and group sends share one allowance, so they also share one per-sender lock.
const SEND_LOCK = 727006;
export const lockSender = (tx: Tx, userId: number) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(${SEND_LOCK}, ${userId})`);

const pair = (a: number, b: number) => and(eq(dmThreads.userLo, Math.min(a, b)), eq(dmThreads.userHi, Math.max(a, b)));
const sentBy = (threadId: number, userId: number) =>
  and(eq(dmMessages.threadId, threadId), eq(dmMessages.senderId, userId));

const linkPattern = /https?:\/\/[^\s<>"']+/gi;
const linksIn = (body: string): string[] => [
  ...new Set((body.match(linkPattern) ?? []).map((url) => url.replace(/[.,;:!?)\]}'"]+$/, ""))),
];

const personColumns = {
  ...appearanceCols,
  id: users.id,
  username: users.username,
  realname: users.realname,
  image: users.imageId,
};

const peopleColumns = {
  ...styleCols,
  id: users.id,
  username: users.username,
  realname: users.realname,
  image: users.imageId,
};

export const person = (id: number): Promise<DmUser | null> =>
  first(db.select(personColumns).from(users).where(eq(users.id, id)).limit(1));

export function pagePeer(viewerId: number, peerId: number) {
  const blocked = (blockerId: number, blockedId: number) =>
    exists(
      db
        .select({ one: sql`1` })
        .from(blocks)
        .where(and(eq(blocks.blockerId, blockerId), eq(blocks.blockedId, blockedId)))
    );
  const following = db
    .select({ one: sql`1` })
    .from(follows)
    .where(and(eq(follows.followerId, peerId), eq(follows.followeeId, viewerId)));
  return first(
    db
      .select({
        user: personColumns,
        banned: users.banned,
        dmPolicy: users.dmPolicy,
        blocked: sql<boolean>`${blocked(viewerId, peerId)}`,
        blockedByPeer: sql<boolean>`${blocked(peerId, viewerId)}`,
        known: sql<boolean>`${exists(following)}`,
      })
      .from(users)
      .where(eq(users.id, peerId))
      .limit(1)
  );
}

export const people = async (ids: number[]): Promise<DmUser[]> =>
  withCosmetics(await db.select(peopleColumns).from(users).where(inArray(users.id, ids)));

export async function followersAmong(ids: number[], followee: number): Promise<Set<number>> {
  const rows = await db
    .select({ id: follows.followerId })
    .from(follows)
    .where(and(inArray(follows.followerId, ids), eq(follows.followeeId, followee)));
  return new Set(rows.map((r) => r.id));
}

export async function isFollowing(follower: number, followee: number): Promise<boolean> {
  const row = await first(
    db
      .select({ one: sql`1` })
      .from(follows)
      .where(and(eq(follows.followerId, follower), eq(follows.followeeId, followee)))
      .limit(1)
  );
  return !!row;
}

export const threadOf = (a: number, b: number): Promise<Thread | null> =>
  first(db.select().from(dmThreads).where(pair(a, b)).limit(1));

export const threadFor = (id: number, userId: number): Promise<Thread | null> =>
  first(
    db
      .select()
      .from(dmThreads)
      .where(and(eq(dmThreads.id, id), or(eq(dmThreads.userLo, userId), eq(dmThreads.userHi, userId))))
      .limit(1)
  );

export async function setMuted(id: number, userId: number, side: Side, muted: boolean): Promise<boolean> {
  const participant = side === "lo" ? dmThreads.userLo : dmThreads.userHi;
  const [row] = await db
    .update(dmThreads)
    .set(side === "lo" ? { loMuted: muted } : { hiMuted: muted })
    .where(
      and(
        eq(dmThreads.id, id),
        eq(participant, userId),
        or(ne(dmThreads.status, "declined"), eq(dmThreads.requesterId, userId))
      )
    )
    .returning({ id: dmThreads.id });
  return !!row;
}

export const activeThreadFor = (id: number, userId: number): Promise<Thread | null> =>
  first(
    db
      .select()
      .from(dmThreads)
      .where(
        and(
          eq(dmThreads.id, id),
          or(eq(dmThreads.userLo, userId), eq(dmThreads.userHi, userId)),
          eq(dmThreads.status, "active")
        )
      )
      .limit(1)
  );

// Threads someone cleared that have had nothing since are left out.
const clearedBy = (userId: number) =>
  sql`case when ${dmThreads.userLo} = ${userId} then ${dmThreads.loCleared} else ${dmThreads.hiCleared} end`;

export function listThreads(
  userId: number,
  box: "inbox" | "requests",
  before: number,
  limit: number
): Promise<Thread[]> {
  const which =
    box === "requests"
      ? and(sql`${dmThreads.status} = 'request'`, ne(dmThreads.requesterId, userId))
      : or(eq(dmThreads.status, "active"), eq(dmThreads.requesterId, userId));
  return db
    .select()
    .from(dmThreads)
    .where(
      and(
        or(eq(dmThreads.userLo, userId), eq(dmThreads.userHi, userId)),
        which,
        gt(dmThreads.lastMessageId, clearedBy(userId)),
        lt(dmThreads.lastAt, before)
      )
    )
    .orderBy(desc(dmThreads.lastAt))
    .limit(limit);
}

const unreadOf = (userId: number) =>
  sql<number>`case when ${dmThreads.userLo} = ${userId} then ${dmThreads.loUnread} else ${dmThreads.hiUnread} end`;

export function unreadCountsQuery(userId: number) {
  return db
    .select({
      unread: sql<number>`count(*) filter (where ${dmThreads.status} = 'active' and ${unreadOf(userId)} > 0)`.as(
        "unread"
      ),
      requests:
        sql<number>`count(*) filter (where ${dmThreads.status} = 'request' and ${dmThreads.requesterId} <> ${userId} and ${unreadOf(userId)} > 0)`.as(
          "requests"
        ),
    })
    .from(dmThreads)
    .where(
      or(
        and(eq(dmThreads.userLo, userId), eq(dmThreads.loMuted, false)),
        and(eq(dmThreads.userHi, userId), eq(dmThreads.hiMuted, false))
      )
    );
}

export async function unreadCounts(userId: number): Promise<DmCounts> {
  const [row] = await unreadCountsQuery(userId);
  return { unread: row?.unread ?? 0, requests: row?.requests ?? 0 };
}

/** The same counts as unreadCounts, for a whole set of viewers in one grouped query. */
export async function unreadCountsFor(userIds: number[]): Promise<Map<number, DmCounts>> {
  const out = new Map<number, DmCounts>();
  if (!userIds.length) return out;
  const rows = [
    ...(await db.execute<{ id: number; unread: number; requests: number }>(sql`
      WITH viewers AS (
        SELECT unnest(${sql.param(userIds)}::int[]) AS id
      ),
      sides AS (
        SELECT v.id AS viewer, t.status, t.requester_id,
          CASE WHEN v.id = t.user_lo THEN t.lo_unread ELSE t.hi_unread END AS unread
        FROM viewers v
        JOIN ${dmThreads} AS t ON t.user_lo = v.id AND NOT t.lo_muted
        UNION ALL
        SELECT v.id, t.status, t.requester_id,
          CASE WHEN v.id = t.user_lo THEN t.lo_unread ELSE t.hi_unread END
        FROM viewers v
        JOIN ${dmThreads} AS t ON t.user_hi = v.id AND NOT t.hi_muted
      )
      SELECT s.viewer AS id,
        count(*) FILTER (WHERE s.status = 'active' AND s.unread > 0) AS unread,
        count(*) FILTER (WHERE s.status = 'request' AND s.requester_id <> s.viewer AND s.unread > 0) AS requests
      FROM sides s
      GROUP BY s.viewer
    `)),
  ];
  for (const row of rows) out.set(row.id, { unread: Number(row.unread), requests: Number(row.requests) });
  return out;
}

export type UnreadMessageCounts = { messages: number; people: number };

export async function unreadSinceFor(
  viewers: { id: number; since: number }[]
): Promise<Map<number, UnreadMessageCounts>> {
  if (!viewers.length) return new Map();
  // Count distinct senders within each source so someone who sent both kinds still counts twice.
  const rows = await db.execute<UnreadMessageCounts & { id: number }>(sql`
    WITH viewers AS (
      SELECT id, since FROM unnest(
        ${sql.param(viewers.map((v) => v.id))}::int[],
        ${sql.param(viewers.map((v) => v.since))}::int[]
      ) AS v(id, since)
    ),
    counts AS (
      SELECT v.id, count(*) AS messages, count(DISTINCT m.sender_id) AS people
      FROM viewers v
      JOIN ${dmThreads} t ON (t.user_lo = v.id AND NOT t.lo_muted) OR (t.user_hi = v.id AND NOT t.hi_muted)
      JOIN ${dmMessages} m ON m.thread_id = t.id
      WHERE t.status <> 'declined'
        AND m.sender_id <> v.id AND m.deleted_at IS NULL AND m.created_at > v.since
        AND m.id > CASE WHEN t.user_lo = v.id THEN greatest(t.lo_read, t.lo_cleared)
                       ELSE greatest(t.hi_read, t.hi_cleared) END
      GROUP BY v.id
      UNION ALL
      SELECT v.id, count(*), count(DISTINCT m.sender_id)
      FROM viewers v
      JOIN ${dmGroupMembers} g ON g.user_id = v.id AND NOT g.muted
      JOIN ${dmGroupMessages} m ON m.group_id = g.group_id
      WHERE m.sender_id <> v.id AND m.deleted_at IS NULL AND m.created_at > v.since
        AND m.event IS NULL AND m.id > greatest(g.read_id, g.cleared_id)
      GROUP BY v.id
    )
    SELECT id, sum(messages) AS messages, sum(people) AS people
    FROM counts
    GROUP BY id
  `);
  return new Map(rows.map(({ id, messages, people }) => [id, { messages: Number(messages), people: Number(people) }]));
}

export const setStatus = async (threadId: number, status: "active" | "declined"): Promise<void> => {
  await db.update(dmThreads).set({ status }).where(eq(dmThreads.id, threadId));
};
export const markRead = async (threadId: number, side: Side, messageId: number): Promise<number | null> => {
  const read = side === "lo" ? dmThreads.loRead : dmThreads.hiRead;
  const cleared = side === "lo" ? dmThreads.loCleared : dmThreads.hiCleared;
  const unread = side === "lo" ? dmThreads.loUnread : dmThreads.hiUnread;
  const viewer = side === "lo" ? dmThreads.userLo : dmThreads.userHi;
  const readNow = sql`(SELECT count(*) FROM ${dmMessages} AS m
    WHERE m.thread_id = ${dmThreads.id}
      AND m.id > greatest(${read}, ${cleared})
      AND m.id <= ${messageId}
      AND m.sender_id <> ${viewer}
      AND m.deleted_at IS NULL)`;
  const [row] = await db
    .update(dmThreads)
    .set(
      side === "lo"
        ? { loRead: sql`GREATEST(${read}, ${messageId})`, loUnread: sql`GREATEST(0, ${unread} - ${readNow})` }
        : { hiRead: sql`GREATEST(${read}, ${messageId})`, hiUnread: sql`GREATEST(0, ${unread} - ${readNow})` }
    )
    .where(eq(dmThreads.id, threadId))
    .returning({ read });
  return row?.read ?? null;
};
export const clearFor = async (threadId: number, side: Side, messageId: number): Promise<void> => {
  const set =
    side === "lo"
      ? { loCleared: messageId, loRead: messageId, loUnread: 0 }
      : { hiCleared: messageId, hiRead: messageId, hiUnread: 0 };
  await db.update(dmThreads).set(set).where(eq(dmThreads.id, threadId));
};

// The newest message in each thread since `userId` cleared it.
export const lastMessages = (threadIds: number[], userId: number): Promise<Message[]> =>
  db
    .selectDistinctOn([dmMessages.threadId], getTableColumns(dmMessages))
    .from(dmMessages)
    .innerJoin(dmThreads, eq(dmThreads.id, dmMessages.threadId))
    .where(and(inArray(dmMessages.threadId, threadIds), gt(dmMessages.id, clearedBy(userId))))
    .orderBy(dmMessages.threadId, desc(dmMessages.id));

export async function sentByThread(threadIds: number[], userId: number): Promise<Map<number, number>> {
  if (!threadIds.length) return new Map();
  const rows = await db
    .select({ id: dmMessages.threadId, c: count() })
    .from(dmMessages)
    .where(and(inArray(dmMessages.threadId, threadIds), eq(dmMessages.senderId, userId)))
    .groupBy(dmMessages.threadId);
  return new Map(rows.map((r) => [r.id, r.c]));
}

export const sentIn = async (threadId: number, userId: number): Promise<number> =>
  (await db.select({ c: count() }).from(dmMessages).where(sentBy(threadId, userId)))[0]?.c ?? 0;

export async function pageCounts(t: Thread, userId: number): Promise<{ unread: number; sent: number }> {
  const unread = t.userLo === userId ? t.loUnread : t.hiUnread;
  const sent = t.status !== "active" && t.requesterId === userId ? await sentIn(t.id, userId) : 0;
  return { unread, sent };
}

/** The newest message id the client says it showed; anything else reads as nothing seen. */
export const seenUpTo = (v: unknown): number => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
};

export const topMessageId = async (threadId: number): Promise<number> =>
  (
    await db
      .select({ top: max(dmMessages.id) })
      .from(dmMessages)
      .where(eq(dmMessages.threadId, threadId))
  )[0]?.top ?? 0;

export const messagesBetween = (
  threadId: number,
  afterId: number,
  beforeId: number | undefined,
  limit: number,
  ascending = false
): Promise<(Message & { reactions: DmReaction[] })[]> =>
  db
    .select({
      ...getTableColumns(dmMessages),
      reactions: sql<DmReaction[]>`coalesce((
        select json_agg(json_build_object('emoji', x.emoji, 'users', x.users) order by x.ord)
        from (
          select r.emoji, array_agg(r.user_id order by r.created_at) as users, min(r.created_at) as ord
          from ${dmReactions} r
          where r.message_id = ${dmMessages.id}
          group by r.emoji
        ) x
      ), '[]'::json)`,
    })
    .from(dmMessages)
    .where(
      and(
        eq(dmMessages.threadId, threadId),
        gt(dmMessages.id, afterId),
        beforeId === undefined ? undefined : lt(dmMessages.id, beforeId)
      )
    )
    .orderBy(ascending ? asc(dmMessages.id) : desc(dmMessages.id))
    .limit(limit);

export const searchMessages = (threadId: number, cleared: number, before: number, pattern: string, limit: number) =>
  db
    .select({ id: dmMessages.id, from: dmMessages.senderId, body: dmMessages.body, at: dmMessages.createdAt })
    .from(dmMessages)
    .where(
      and(
        eq(dmMessages.threadId, threadId),
        gt(dmMessages.id, cleared),
        lte(dmMessages.id, before - 1),
        isNull(dmMessages.deletedAt),
        ilike(dmMessages.body, pattern)
      )
    )
    .orderBy(desc(dmMessages.id))
    .limit(limit);

// Only look up the newest separately when the cursor could have excluded it.
export const latestOutsidePage = (threadId: number, cleared: number, before: number) =>
  first(
    db
      .select()
      .from(dmMessages)
      .where(and(eq(dmMessages.threadId, threadId), gt(dmMessages.id, cleared), sql`${dmMessages.id} >= ${before}`))
      .orderBy(desc(dmMessages.id))
      .limit(1)
  );

export const mentions = async (threadId: number, afterId: number, url: string): Promise<boolean> =>
  !!(await first(
    db
      .select({ id: dmMessages.id })
      .from(dmMessages)
      .where(
        and(
          eq(dmMessages.threadId, threadId),
          gt(dmMessages.id, afterId),
          isNull(dmMessages.deletedAt),
          arrayContains(dmMessages.links, [url])
        )
      )
      .limit(1)
  ));

export const findMessage = (id: number): Promise<Message | null> =>
  first(db.select().from(dmMessages).where(eq(dmMessages.id, id)).limit(1));

export const ownMessage = (id: number, senderId: number): Promise<Message | null> =>
  first(
    db
      .select()
      .from(dmMessages)
      .where(and(eq(dmMessages.id, id), eq(dmMessages.senderId, senderId)))
      .limit(1)
  );

export type Removed = { id: number; threadId: number; userLo: number; userHi: number };
export async function softDeleteTx(conn: Conn, id: number, byUserId: number, at: number): Promise<Removed | null> {
  const m = (
    await conn
      .select({
        id: dmMessages.id,
        threadId: dmMessages.threadId,
        deletedAt: dmMessages.deletedAt,
        senderId: dmMessages.senderId,
        userLo: dmThreads.userLo,
        userHi: dmThreads.userHi,
        loRead: dmThreads.loRead,
        hiRead: dmThreads.hiRead,
        loCleared: dmThreads.loCleared,
        hiCleared: dmThreads.hiCleared,
      })
      .from(dmMessages)
      .innerJoin(dmThreads, eq(dmThreads.id, dmMessages.threadId))
      .where(eq(dmMessages.id, id))
  )[0];
  if (!m || m.deletedAt) return null;
  await conn.update(dmMessages).set({ deletedAt: at, deletedBy: byUserId }).where(eq(dmMessages.id, id));
  const recipientLo = m.senderId === m.userHi;
  const seen = recipientLo ? Math.max(m.loRead, m.loCleared) : Math.max(m.hiRead, m.hiCleared);
  if (m.id > seen) {
    await conn
      .update(dmThreads)
      .set(
        recipientLo
          ? { loUnread: sql`GREATEST(0, ${dmThreads.loUnread} - 1)` }
          : { hiUnread: sql`GREATEST(0, ${dmThreads.hiUnread} - 1)` }
      )
      .where(eq(dmThreads.id, m.threadId));
  }
  return { id: m.id, threadId: m.threadId, userLo: m.userLo, userHi: m.userHi };
}

export async function reportedMessageTx(conn: Conn, id: number): Promise<ReportedMessage | null> {
  const m = (
    await conn
      .select({ ...getTableColumns(dmMessages), userLo: dmThreads.userLo, userHi: dmThreads.userHi })
      .from(dmMessages)
      .innerJoin(dmThreads, eq(dmThreads.id, dmMessages.threadId))
      .where(eq(dmMessages.id, id))
  )[0];
  if (!m) return null;
  const names = new Map<number, string>();
  const name = async (uid: number) => {
    const cached = names.get(uid);
    if (cached) return cached;
    const row = (await conn.select({ username: users.username }).from(users).where(eq(users.id, uid)))[0];
    const known = row?.username ?? "(deleted)";
    names.set(uid, known);
    return known;
  };
  // the 11 newest messages near it, narrowed to five either side of where it sits among them
  const near = (
    await conn
      .select()
      .from(dmMessages)
      .where(and(eq(dmMessages.threadId, m.threadId), between(dmMessages.id, m.id - 200, m.id + 200)))
      .orderBy(desc(dmMessages.id))
      .limit(11)
  ).reverse();
  const at = near.findIndex((x) => x.id === m.id);
  const lines: string[] = [];
  for (const [i, x] of near.entries()) {
    if (Math.abs(at - i) > 5) continue;
    const marker = x.id === m.id ? ">> " : "";
    lines.push(`${marker}${await name(x.senderId)}: ${x.body}`);
  }
  return {
    authorId: m.senderId,
    author: await name(m.senderId),
    participants: [m.userLo, m.userHi],
    threadId: m.threadId,
    text: `${m.body}\n\n--- conversation around it ---\n${lines.join("\n")}`,
    where: `Direct message between ${await name(m.userLo)} and ${await name(m.userHi)}`,
    link: `/admin/messages/${m.threadId}`,
  };
}

export async function reportedMessagesTx(conn: Conn, ids: number[]): Promise<Map<number, ReportedMessage>> {
  if (!ids.length) return new Map();
  const target = alias(dmMessages, "report_message");
  const near = conn
    .select({ id: dmMessages.id, sender: dmMessages.senderId, body: dmMessages.body })
    .from(dmMessages)
    .where(
      and(
        eq(dmMessages.threadId, target.threadId),
        between(dmMessages.id, sql`${target.id} - 200`, sql`${target.id} + 200`)
      )
    )
    .orderBy(desc(dmMessages.id))
    .limit(11)
    .as("near");
  const rows = await conn
    .select({
      id: target.id,
      threadId: target.threadId,
      sender: target.senderId,
      body: target.body,
      lo: dmThreads.userLo,
      hi: dmThreads.userHi,
      near: { id: near.id, sender: near.sender, body: near.body },
    })
    .from(target)
    .innerJoin(dmThreads, eq(dmThreads.id, target.threadId))
    .innerJoinLateral(near, sql`true`)
    .where(inArray(target.id, ids))
    .orderBy(asc(target.id), asc(near.id));
  if (!rows.length) return new Map();

  const userIds = [...new Set(rows.flatMap((r) => [r.sender, r.lo, r.hi, r.near.sender]))];
  const people = await conn
    .select({ id: users.id, name: users.username })
    .from(users)
    .where(inArray(users.id, userIds));
  const names = new Map(people.map(({ id, name }) => [id, name]));
  const nameOf = (id: number) => names.get(id) ?? "(deleted)";
  return new Map(
    [...Map.groupBy(rows, (row) => row.id)].map(([id, group]) => {
      const { sender, body, threadId, lo, hi } = group[0]!;
      const position = group.findIndex((row) => row.near.id === id);
      const lines = group.slice(Math.max(0, position - 5), position + 6).map(({ near }) => {
        const marker = near.id === id ? ">> " : "";
        return `${marker}${nameOf(near.sender)}: ${near.body}`;
      });
      return [
        id,
        {
          authorId: sender,
          author: nameOf(sender),
          participants: [lo, hi],
          threadId,
          text: `${body}\n\n--- conversation around it ---\n${lines.join("\n")}`,
          where: `Direct message between ${nameOf(lo)} and ${nameOf(hi)}`,
          link: `/admin/messages/${threadId}`,
        },
      ];
    })
  );
}

export const threadOfTx = async (tx: Tx, a: number, b: number): Promise<Thread | null> =>
  (await tx.select().from(dmThreads).where(pair(a, b)))[0] ?? null;

export async function setStatusTx(tx: Tx, threadId: number, status: "active"): Promise<void> {
  await tx.update(dmThreads).set({ status }).where(eq(dmThreads.id, threadId));
}
export const sentInTx = async (tx: Tx, threadId: number, userId: number): Promise<number> =>
  (await tx.select({ c: count() }).from(dmMessages).where(sentBy(threadId, userId)))[0]?.c ?? 0;

export const sentSinceTx = async (tx: Tx, userId: number, since: number): Promise<number> =>
  (
    await tx
      .select({ c: count() })
      .from(dmMessages)
      .where(and(eq(dmMessages.senderId, userId), gt(dmMessages.createdAt, since)))
  )[0]?.c ?? 0;

export const startedSinceTx = async (tx: Tx, userId: number, since: number): Promise<number> =>
  (
    await tx
      .select({ c: count() })
      .from(dmThreads)
      .where(and(eq(dmThreads.requesterId, userId), gt(dmThreads.createdAt, since)))
  )[0]?.c ?? 0;

export const copiesSinceTx = async (tx: Tx, userId: number, since: number, body: string): Promise<number> =>
  (
    await tx
      .select({ c: countDistinct(dmMessages.threadId) })
      .from(dmMessages)
      .where(and(eq(dmMessages.senderId, userId), gt(dmMessages.createdAt, since), eq(dmMessages.body, body)))
  )[0]?.c ?? 0;

export async function createThreadTx(
  tx: Tx,
  from: number,
  to: number,
  status: "active" | "request",
  at: number
): Promise<Thread> {
  const values = {
    userLo: Math.min(from, to),
    userHi: Math.max(from, to),
    status,
    requesterId: from,
    createdAt: at,
    lastAt: at,
  };
  return (await tx.insert(dmThreads).values(values).returning())[0];
}

// Also moves the thread to the top and marks it read for the sender.
export async function addMessageTx(
  tx: Tx,
  thread: Thread,
  senderId: number,
  body: string,
  at: number
): Promise<{ message: Message; thread: Thread }> {
  const message = (
    await tx
      .insert(dmMessages)
      .values({ threadId: thread.id, senderId, body, createdAt: at, links: linksIn(body) })
      .returning()
  )[0];
  const read = thread.userLo === senderId ? { loRead: message.id } : { hiRead: message.id };
  const unread =
    thread.userLo === senderId
      ? { hiUnread: sql`${dmThreads.hiUnread} + 1` }
      : { loUnread: sql`${dmThreads.loUnread} + 1` };
  const [updated] = await tx
    .update(dmThreads)
    .set({ lastAt: at, lastMessageId: message.id, ...read, ...unread })
    .where(eq(dmThreads.id, thread.id))
    .returning();
  return { message, thread: updated };
}

// An open flag per account and kind: concurrent reports land on the partial unique index.
export async function raiseFlag(f: Flag, at: number): Promise<void> {
  await db
    .insert(dmFlags)
    .values({ userId: f.userId, kind: f.kind, detail: f.detail, sample: f.sample.slice(0, 500), createdAt: at })
    .onConflictDoNothing();
}
