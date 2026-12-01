import {
  aliasedTable,
  and,
  asc,
  between,
  count,
  desc,
  eq,
  exists,
  getTableColumns,
  gt,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  max,
  ne,
  notExists,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { db, type Conn, type Tx } from "../db/client";
import {
  blocks,
  dmGroupMembers,
  dmGroupMessages,
  dmGroupReactions,
  dmGroups,
  dmThreads,
  follows,
  users,
} from "../db/schema";
import { fail } from "../http";
import { first } from "../util";
import { styleCols, withCosmetics } from "../users/appearance";
import type { DmReaction, DmUser, ReportedMessage } from "../../shared/dm";

export type Group = typeof dmGroups.$inferSelect;
export type Member = typeof dmGroupMembers.$inferSelect;
export type GroupMessage = typeof dmGroupMessages.$inferSelect & { name: string };
export type GroupRemoved = { id: number; groupId: number };

export const findGroup = (id: number) => first(db.select().from(dmGroups).where(eq(dmGroups.id, id)).limit(1));

const personColumns = {
  ...styleCols,
  id: users.id,
  username: users.username,
  realname: users.realname,
  image: users.imageId,
};
const messageColumns = { ...getTableColumns(dmGroupMessages), name: users.username };
const membership = (groupId: number, userId: number) =>
  and(eq(dmGroupMembers.groupId, groupId), eq(dmGroupMembers.userId, userId));

export async function setMuted(groupId: number, userId: number, muted: boolean): Promise<boolean> {
  const [row] = await db
    .update(dmGroupMembers)
    .set({ muted })
    .where(membership(groupId, userId))
    .returning({ id: dmGroupMembers.groupId });
  return !!row;
}

export async function lockTx(tx: Tx, groupId: number): Promise<boolean> {
  const rows = await tx.select({ id: dmGroups.id }).from(dmGroups).where(eq(dmGroups.id, groupId)).for("update");
  return rows.length > 0;
}

export async function isMemberTx(tx: Tx, groupId: number, userId: number): Promise<boolean> {
  const [row] = await tx
    .select({ userId: dmGroupMembers.userId })
    .from(dmGroupMembers)
    .where(membership(groupId, userId))
    .limit(1);
  return !!row;
}

export async function groupFor(id: number, userId: number): Promise<{ group: Group; member: Member } | null> {
  const row = await first(
    db
      .select({ group: dmGroups, member: dmGroupMembers })
      .from(dmGroups)
      .innerJoin(dmGroupMembers, eq(dmGroupMembers.groupId, dmGroups.id))
      .where(and(eq(dmGroups.id, id), eq(dmGroupMembers.userId, userId)))
      .limit(1)
  );
  return row;
}

export const membersOf = async (
  groupIds: number[]
): Promise<(DmUser & { groupId: number; unread: number; clearedId: number; muted: boolean })[]> =>
  withCosmetics(
    await db
      .select({
        ...personColumns,
        groupId: dmGroupMembers.groupId,
        unread: dmGroupMembers.unread,
        clearedId: dmGroupMembers.clearedId,
        muted: dmGroupMembers.muted,
      })
      .from(dmGroupMembers)
      .innerJoin(users, eq(users.id, dmGroupMembers.userId))
      .where(inArray(dmGroupMembers.groupId, groupIds))
      .orderBy(asc(dmGroupMembers.joinedAt), asc(users.id))
  );

export async function memberIds(groupId: number): Promise<number[]> {
  const rows = await db
    .select({ id: dmGroupMembers.userId })
    .from(dmGroupMembers)
    .where(eq(dmGroupMembers.groupId, groupId));
  return rows.map((r) => r.id);
}

export const listGroups = (
  userId: number,
  before: number,
  limit: number
): Promise<{ group: Group; member: Member }[]> =>
  db
    .select({ group: dmGroups, member: dmGroupMembers })
    .from(dmGroups)
    .innerJoin(dmGroupMembers, eq(dmGroupMembers.groupId, dmGroups.id))
    .where(and(eq(dmGroupMembers.userId, userId), lt(dmGroups.lastAt, before)))
    .orderBy(desc(dmGroups.lastAt))
    .limit(limit);

// The people someone has an accepted conversation with, which is who they may add to a group.
export async function contacts(userId: number, members: number[], admin: boolean): Promise<DmUser[]> {
  const other = sql`case when ${dmThreads.userLo} = ${userId} then ${dmThreads.userHi} else ${dmThreads.userLo} end`;
  const people = [...new Set([userId, ...members])];
  const blocked = db
    .select({ id: blocks.blockerId })
    .from(blocks)
    .where(
      or(
        and(eq(blocks.blockerId, users.id), inArray(blocks.blockedId, people)),
        and(eq(blocks.blockedId, users.id), inArray(blocks.blockerId, people))
      )
    );
  const followsViewer = db
    .select({ id: follows.followerId })
    .from(follows)
    .where(and(eq(follows.followerId, users.id), eq(follows.followeeId, userId)));
  return db
    .select({
      id: users.id,
      username: users.username,
      realname: users.realname,
      image: users.imageId,
    })
    .from(dmThreads)
    .innerJoin(users, eq(users.id, other))
    .where(
      and(
        or(eq(dmThreads.userLo, userId), eq(dmThreads.userHi, userId)),
        eq(dmThreads.status, "active"),
        eq(users.banned, false),
        notInArray(users.id, people),
        notExists(blocked),
        admin
          ? undefined
          : and(ne(users.dmPolicy, "nobody"), or(ne(users.dmPolicy, "following"), exists(followsViewer)))
      )
    )
    .orderBy(desc(dmThreads.lastAt))
    .limit(200);
}

export async function activeThreadPeers(userId: number, ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const rows = await db
    .select({ lo: dmThreads.userLo, hi: dmThreads.userHi })
    .from(dmThreads)
    .where(
      and(
        eq(dmThreads.status, "active"),
        or(
          and(eq(dmThreads.userLo, userId), inArray(dmThreads.userHi, ids)),
          and(eq(dmThreads.userHi, userId), inArray(dmThreads.userLo, ids))
        )
      )
    );
  return new Set(rows.map((r) => (r.lo === userId ? r.hi : r.lo)));
}

export async function blockedPairs(ids: number[]): Promise<Set<string>> {
  if (ids.length < 2) return new Set();
  const rows = await db
    .select({ blocker: blocks.blockerId, blocked: blocks.blockedId })
    .from(blocks)
    .where(and(inArray(blocks.blockerId, ids), inArray(blocks.blockedId, ids)));
  return new Set(rows.map((r) => `${Math.min(r.blocker, r.blocked)}:${Math.max(r.blocker, r.blocked)}`));
}

export async function hasActiveThread(a: number, b: number): Promise<boolean> {
  const row = await first(
    db
      .select({ one: sql`1` })
      .from(dmThreads)
      .where(
        and(eq(dmThreads.userLo, Math.min(a, b)), eq(dmThreads.userHi, Math.max(a, b)), eq(dmThreads.status, "active"))
      )
      .limit(1)
  );
  return !!row;
}

const mineIn = (userId: number) =>
  and(eq(dmGroupMembers.groupId, dmGroupMessages.groupId), eq(dmGroupMembers.userId, userId));

// The newest line in each group since `userId` cleared it.
export const lastMessages = (groupIds: number[], userId: number): Promise<GroupMessage[]> =>
  db
    .selectDistinctOn([dmGroupMessages.groupId], messageColumns)
    .from(dmGroupMessages)
    .innerJoin(users, eq(users.id, dmGroupMessages.senderId))
    .innerJoin(dmGroupMembers, mineIn(userId))
    .where(and(inArray(dmGroupMessages.groupId, groupIds), gt(dmGroupMessages.id, dmGroupMembers.clearedId)))
    .orderBy(dmGroupMessages.groupId, desc(dmGroupMessages.id));

export const messageById = (id: number): Promise<GroupMessage> =>
  db
    .select(messageColumns)
    .from(dmGroupMessages)
    .innerJoin(users, eq(users.id, dmGroupMessages.senderId))
    .where(eq(dmGroupMessages.id, id))
    .then((rows) => rows[0]);

const notifyingUnread = (userId: number) =>
  and(eq(dmGroupMembers.userId, userId), gt(dmGroupMembers.unread, 0), eq(dmGroupMembers.muted, false));

export const unreadGroupsCount = (userId: number) => db.$count(dmGroupMembers, notifyingUnread(userId));

export async function unreadGroups(userId: number): Promise<number> {
  return (await db.select({ c: count() }).from(dmGroupMembers).where(notifyingUnread(userId)))[0].c;
}

/** The same count as unreadGroups, for a whole set of viewers in one grouped query. */
export async function unreadGroupsFor(userIds: number[]): Promise<Map<number, number>> {
  if (!userIds.length) return new Map();
  const rows = [
    ...(await db.execute<{ id: number; c: number }>(sql`
      SELECT g.user_id AS id, count(*) AS c
      FROM ${dmGroupMembers} AS g
      JOIN unnest(${sql.param(userIds)}::int[]) AS v(id) ON v.id = g.user_id
      WHERE g.unread > 0 AND NOT g.muted
      GROUP BY g.user_id
    `)),
  ];
  return new Map(rows.map((row) => [row.id, Number(row.c)]));
}

const topIn = async (conn: Conn, groupId: number): Promise<number> =>
  (
    await conn
      .select({ top: max(dmGroupMessages.id) })
      .from(dmGroupMessages)
      .where(eq(dmGroupMessages.groupId, groupId))
  )[0].top ?? 0;

export const topMessageId = (groupId: number): Promise<number> => topIn(db, groupId);

const betweenIds = (groupId: number, afterId: number, beforeId?: number) =>
  and(
    eq(dmGroupMessages.groupId, groupId),
    gt(dmGroupMessages.id, afterId),
    beforeId === undefined ? undefined : lt(dmGroupMessages.id, beforeId)
  );

export const messagesBetween = (
  groupId: number,
  afterId: number,
  beforeId: number | undefined,
  limit: number,
  ascending = false
) =>
  db
    .select({
      ...messageColumns,
      reactions: sql<DmReaction[]>`coalesce((
        select json_agg(json_build_object('emoji', x.emoji, 'users', x.users) order by x.ord)
        from (
          select r.emoji, array_agg(r.user_id order by r.created_at) as users, min(r.created_at) as ord
          from ${dmGroupReactions} r
          where r.message_id = ${dmGroupMessages.id}
          group by r.emoji
        ) x
      ), '[]'::json)`,
    })
    .from(dmGroupMessages)
    .innerJoin(users, eq(users.id, dmGroupMessages.senderId))
    .where(betweenIds(groupId, afterId, beforeId))
    .orderBy(ascending ? asc(dmGroupMessages.id) : desc(dmGroupMessages.id))
    .limit(limit);

export function searchMessages(groupId: number, viewer: Member, before: number, pattern: string, limit: number) {
  const blockedSender = db
    .select({ one: sql`1` })
    .from(blocks)
    .where(
      or(
        and(eq(blocks.blockerId, viewer.userId), eq(blocks.blockedId, dmGroupMessages.senderId)),
        and(eq(blocks.blockedId, viewer.userId), eq(blocks.blockerId, dmGroupMessages.senderId))
      )
    );
  return db
    .select({
      id: dmGroupMessages.id,
      from: dmGroupMessages.senderId,
      body: dmGroupMessages.body,
      at: dmGroupMessages.createdAt,
      name: users.username,
    })
    .from(dmGroupMessages)
    .innerJoin(users, eq(users.id, dmGroupMessages.senderId))
    .where(
      and(
        betweenIds(groupId, viewer.clearedId),
        lte(dmGroupMessages.id, before - 1),
        isNull(dmGroupMessages.deletedAt),
        isNull(dmGroupMessages.event),
        ilike(dmGroupMessages.body, pattern),
        notExists(blockedSender)
      )
    )
    .orderBy(desc(dmGroupMessages.id))
    .limit(limit);
}

export const mentionedBy = async (groupId: number, afterId: number, url: string): Promise<number[]> =>
  (
    await db
      .selectDistinct({ id: dmGroupMessages.senderId })
      .from(dmGroupMessages)
      .where(
        and(
          eq(dmGroupMessages.groupId, groupId),
          gt(dmGroupMessages.id, afterId),
          isNull(dmGroupMessages.deletedAt),
          isNull(dmGroupMessages.event),
          sql`strpos(${dmGroupMessages.body}, ${url}) > 0`
        )
      )
      .limit(50)
  ).map((r) => r.id);

export async function markRead(groupId: number, userId: number, messageId: number): Promise<number | null> {
  const readNow = sql`(SELECT count(*) FROM ${dmGroupMessages} AS m
    WHERE m.group_id = ${dmGroupMembers.groupId}
      AND m.id > greatest(${dmGroupMembers.readId}, ${dmGroupMembers.clearedId})
      AND m.id <= ${messageId}
      AND m.sender_id <> ${dmGroupMembers.userId}
      AND m.deleted_at IS NULL
      AND m.event IS NULL)`;
  const [row] = await db
    .update(dmGroupMembers)
    .set({
      readId: sql`GREATEST(${dmGroupMembers.readId}, ${messageId})`,
      unread: sql`GREATEST(0, ${dmGroupMembers.unread} - ${readNow})`,
    })
    .where(membership(groupId, userId))
    .returning({ readId: dmGroupMembers.readId });
  return row?.readId ?? null;
}

export const findMessage = (id: number) =>
  first(
    db
      .select()
      .from(dmGroupMessages)
      .where(and(eq(dmGroupMessages.id, id), isNull(dmGroupMessages.event)))
      .limit(1)
  );

export const ownMessage = (id: number, senderId: number) =>
  first(
    db
      .select()
      .from(dmGroupMessages)
      .where(and(eq(dmGroupMessages.id, id), eq(dmGroupMessages.senderId, senderId), isNull(dmGroupMessages.event)))
      .limit(1)
  );

export async function createTx(tx: Tx, ownerId: number, title: string, at: number): Promise<Group> {
  const [group] = await tx.insert(dmGroups).values({ title, ownerId, createdAt: at, lastAt: at }).returning();
  await tx.insert(dmGroupMembers).values({ groupId: group.id, userId: ownerId, joinedAt: at });
  return group;
}

// The group row is locked so two adds at once can't both fit under the cap.
export async function addMembersTx(tx: Tx, groupId: number, userIds: number[], at: number, cap: number): Promise<void> {
  if (!userIds.length) return;
  await tx.select({ id: dmGroups.id }).from(dmGroups).where(eq(dmGroups.id, groupId)).for("update");
  const [row] = await tx.select({ n: count() }).from(dmGroupMembers).where(eq(dmGroupMembers.groupId, groupId));
  if (row!.n + userIds.length > cap) fail(400, "groupTooBig", { max: cap });
  const top = await topIn(tx, groupId);
  await tx
    .insert(dmGroupMembers)
    .values(userIds.map((userId) => ({ groupId, userId, joinedAt: at, readId: top, clearedId: top })));
}

export async function addMemberTx(tx: Tx, groupId: number, userId: number, at: number, cap: number): Promise<void> {
  await addMembersTx(tx, groupId, [userId], at, cap);
}

export async function removeMemberTx(tx: Tx, groupId: number, userId: number): Promise<void> {
  await lockTx(tx, groupId);
  await tx.delete(dmGroupMembers).where(membership(groupId, userId));
}

export async function updateTx(tx: Tx, groupId: number, set: { title?: string; ownerId?: number }): Promise<Group> {
  const [group] = await tx.update(dmGroups).set(set).where(eq(dmGroups.id, groupId)).returning();
  return group;
}

export async function dropTx(tx: Tx, groupId: number): Promise<void> {
  await tx.delete(dmGroups).where(eq(dmGroups.id, groupId));
}

export async function longestMemberTx(tx: Tx, groupId: number): Promise<{ id: number; username: string } | null> {
  const rows = await tx
    .select({ id: users.id, username: users.username })
    .from(dmGroupMembers)
    .innerJoin(users, eq(users.id, dmGroupMembers.userId))
    .where(eq(dmGroupMembers.groupId, groupId))
    .orderBy(asc(dmGroupMembers.joinedAt), asc(dmGroupMembers.userId))
    .limit(1);
  return rows[0] ?? null;
}

export async function handOffGroupsTx(tx: Tx, userId: number): Promise<void> {
  await handOffGroupsForUsersTx(tx, [userId]);
}

// Run before deleting users: their groups pass to the longest-standing remaining member.
export async function handOffGroupsForUsersTx(tx: Tx, userIds: number[]): Promise<void> {
  const heir = tx
    .select({ id: dmGroupMembers.userId })
    .from(dmGroupMembers)
    .where(and(eq(dmGroupMembers.groupId, dmGroups.id), notInArray(dmGroupMembers.userId, userIds)))
    .orderBy(asc(dmGroupMembers.joinedAt), asc(dmGroupMembers.userId))
    .limit(1);
  const departingOwners = inArray(dmGroups.ownerId, userIds);
  await tx
    .update(dmGroups)
    .set({ ownerId: sql`coalesce((${heir}), ${dmGroups.ownerId})` })
    .where(departingOwners);
  await tx.delete(dmGroups).where(departingOwners);
}

// Also moves the group to the top and marks it read for the sender.
export async function addMessageTx(
  tx: Tx,
  groupId: number,
  senderId: number,
  body: string,
  event: string | null,
  at: number
): Promise<number> {
  const [m] = await tx
    .insert(dmGroupMessages)
    .values({ groupId, senderId, body, event, createdAt: at })
    .returning({ id: dmGroupMessages.id });
  await tx.update(dmGroups).set({ lastAt: at }).where(eq(dmGroups.id, groupId));
  const read = sql`case when ${dmGroupMembers.userId} = ${senderId} then ${m.id} else ${dmGroupMembers.readId} end`;
  const bump = sql`case when ${dmGroupMembers.userId} = ${senderId} then ${dmGroupMembers.unread} else ${dmGroupMembers.unread} + 1 end`;
  await tx
    .update(dmGroupMembers)
    .set(event ? { readId: read } : { readId: read, unread: bump })
    .where(eq(dmGroupMembers.groupId, groupId));
  return m.id;
}

export const sentSinceTx = async (tx: Tx, userId: number, since: number): Promise<number> =>
  (
    await tx
      .select({ c: count() })
      .from(dmGroupMessages)
      .where(
        and(eq(dmGroupMessages.senderId, userId), gt(dmGroupMessages.createdAt, since), isNull(dmGroupMessages.event))
      )
  )[0].c;

export const createdSinceTx = async (tx: Tx, userId: number, since: number): Promise<number> =>
  (
    await tx
      .select({ c: count() })
      .from(dmGroupMessages)
      .where(
        and(
          eq(dmGroupMessages.senderId, userId),
          gt(dmGroupMessages.createdAt, since),
          eq(dmGroupMessages.event, "created")
        )
      )
  )[0].c;

export async function softDeleteTx(conn: Conn, id: number, byUserId: number, at: number): Promise<GroupRemoved | null> {
  const [m] = await conn
    .update(dmGroupMessages)
    .set({ deletedAt: at, deletedBy: byUserId })
    .where(and(eq(dmGroupMessages.id, id), isNull(dmGroupMessages.deletedAt), isNull(dmGroupMessages.event)))
    .returning({ id: dmGroupMessages.id, groupId: dmGroupMessages.groupId, senderId: dmGroupMessages.senderId });
  if (!m) return null;
  await conn
    .update(dmGroupMembers)
    .set({ unread: sql`GREATEST(0, ${dmGroupMembers.unread} - 1)` })
    .where(
      and(
        eq(dmGroupMembers.groupId, m.groupId),
        ne(dmGroupMembers.userId, m.senderId),
        lt(sql`greatest(${dmGroupMembers.readId}, ${dmGroupMembers.clearedId})`, m.id)
      )
    );
  return m;
}

export async function removed(id: number): Promise<boolean> {
  const row = await first(
    db
      .select({ one: sql`1` })
      .from(dmGroupMessages)
      .where(and(eq(dmGroupMessages.id, id), isNotNull(dmGroupMessages.deletedAt)))
      .limit(1)
  );
  return !!row;
}

export async function reportedMessageTx(conn: Conn, id: number): Promise<ReportedMessage | null> {
  const m = (
    await conn
      .select({ ...messageColumns, title: dmGroups.title })
      .from(dmGroupMessages)
      .innerJoin(users, eq(users.id, dmGroupMessages.senderId))
      .innerJoin(dmGroups, eq(dmGroups.id, dmGroupMessages.groupId))
      .where(and(eq(dmGroupMessages.id, id), isNull(dmGroupMessages.event)))
  )[0];
  if (!m) return null;
  const adjacent = (before: boolean) =>
    conn
      .select(messageColumns)
      .from(dmGroupMessages)
      .innerJoin(users, eq(users.id, dmGroupMessages.senderId))
      .where(
        and(
          eq(dmGroupMessages.groupId, m.groupId),
          before ? between(dmGroupMessages.id, m.id - 200, m.id - 1) : between(dmGroupMessages.id, m.id + 1, m.id + 200)
        )
      )
      .orderBy(before ? desc(dmGroupMessages.id) : asc(dmGroupMessages.id))
      .limit(5);
  const [before, after, people] = await Promise.all([
    adjacent(true),
    adjacent(false),
    conn
      .select({ id: dmGroupMembers.userId, username: users.username })
      .from(dmGroupMembers)
      .innerJoin(users, eq(users.id, dmGroupMembers.userId))
      .where(eq(dmGroupMembers.groupId, m.groupId)),
  ]);
  const lines = [...before.reverse(), m, ...after].map((x) => {
    const marker = x.id === m.id ? ">> " : "";
    return x.event ? `${marker}(${x.body})` : `${marker}${x.name}: ${x.body}`;
  });
  const title = m.title ? `"${m.title}"` : "a group chat";
  return {
    authorId: m.senderId,
    author: m.name,
    participants: people.map((p) => p.id),
    threadId: m.groupId,
    text: `${m.body}\n\n--- conversation around it ---\n${lines.join("\n")}`,
    where: `Message in ${title} with ${people.map((p) => p.username).join(", ")}`,
    link: null,
  };
}

export async function reportedMessagesTx(conn: Conn, ids: number[]): Promise<Map<number, ReportedMessage>> {
  if (!ids.length) return new Map();
  const target = aliasedTable(dmGroupMessages, "report_message");
  const nearSide = (before: boolean) =>
    conn
      .select({
        id: dmGroupMessages.id,
        body: dmGroupMessages.body,
        event: dmGroupMessages.event,
        name: users.username,
      })
      .from(dmGroupMessages)
      .innerJoin(users, eq(users.id, dmGroupMessages.senderId))
      .where(
        and(
          eq(dmGroupMessages.groupId, target.groupId),
          before
            ? between(dmGroupMessages.id, sql`${target.id} - 200`, sql`${target.id} - 1`)
            : between(dmGroupMessages.id, sql`${target.id} + 1`, sql`${target.id} + 200`)
        )
      )
      .orderBy(before ? desc(dmGroupMessages.id) : asc(dmGroupMessages.id))
      .limit(5);
  const near = nearSide(true).unionAll(nearSide(false)).as("near");
  const rows = await conn
    .select({
      id: target.id,
      groupId: target.groupId,
      senderId: target.senderId,
      name: users.username,
      body: target.body,
      title: dmGroups.title,
      near: { id: near.id, body: near.body, event: near.event, name: near.name },
    })
    .from(target)
    .innerJoin(users, eq(users.id, target.senderId))
    .innerJoin(dmGroups, eq(dmGroups.id, target.groupId))
    .leftJoinLateral(near, sql`true`)
    .where(and(inArray(target.id, ids), isNull(target.event)))
    .orderBy(asc(target.id), asc(near.id));
  if (!rows.length) return new Map();

  const groupIds = [...new Set(rows.map((r) => r.groupId))];
  const people = await conn
    .select({ groupId: dmGroupMembers.groupId, id: dmGroupMembers.userId, username: users.username })
    .from(dmGroupMembers)
    .innerJoin(users, eq(users.id, dmGroupMembers.userId))
    .where(inArray(dmGroupMembers.groupId, groupIds));
  const members = Map.groupBy(people, (p) => p.groupId);
  return new Map(
    [...Map.groupBy(rows, (row) => row.id)].map(([id, group]) => {
      const m = group[0]!;
      const nearby = group.flatMap(({ near }) => (near ? [near] : []));
      const before = nearby.filter((row) => row.id < id);
      const after = nearby.filter((row) => row.id > id);
      const line = (row: (typeof nearby)[number]) => (row.event ? `(${row.body})` : `${row.name}: ${row.body}`);
      const lines = [...before.map(line), `>> ${m.name}: ${m.body}`, ...after.map(line)];
      const people = members.get(m.groupId) ?? [];
      const title = m.title ? `"${m.title}"` : "a group chat";
      return [
        id,
        {
          authorId: m.senderId,
          author: m.name,
          participants: people.map((p) => p.id),
          threadId: m.groupId,
          text: `${m.body}\n\n--- conversation around it ---\n${lines.join("\n")}`,
          where: `Message in ${title} with ${people.map((p) => p.username).join(", ")}`,
          link: null,
        },
      ];
    })
  );
}
