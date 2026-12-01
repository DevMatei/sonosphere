import { and, count, desc, eq, gte, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, transact } from "../db/client";
import { auditLog, dmFlags, dmMessages, dmThreads, reports, users } from "../db/schema";
import { matches } from "../db/dialect";
import { first, now } from "../util";
import type { AuditEntry } from "../site/audit";
import { closeReportsTx } from "../moderation/repo";
import { auditTx } from "../site/audit";
import { announceRemoved, removeMessageTx } from "../dm/service";

const DAY = 86400;
export type Thread = typeof dmThreads.$inferSelect;
type Actor = { id: number; username: string };

export const openFlagCount = (): Promise<number> => db.$count(dmFlags, isNull(dmFlags.resolvedAt));

// `pattern` matches either person's username.
type ThreadFilter = { userId: number | null; pattern: string | null; status: string | null };

export async function listThreads(
  f: ThreadFilter,
  limit: number,
  offset: number
): Promise<{ rows: Thread[]; total: number }> {
  const lo = alias(users, "lo");
  const hi = alias(users, "hi");
  const where = and(
    f.userId === null ? undefined : or(eq(dmThreads.userLo, f.userId), eq(dmThreads.userHi, f.userId)),
    f.pattern === null ? undefined : or(matches(lo.usernameNorm, f.pattern), matches(hi.usernameNorm, f.pattern)),
    f.status === null ? undefined : eq(dmThreads.status, f.status)
  );
  const [rows, total] = await Promise.all([
    db
      .select({ thread: dmThreads })
      .from(dmThreads)
      .leftJoin(lo, eq(lo.id, dmThreads.userLo))
      .leftJoin(hi, eq(hi.id, dmThreads.userHi))
      .where(where)
      .orderBy(desc(dmThreads.lastAt), desc(dmThreads.id))
      .limit(limit)
      .offset(offset),
    db
      .select({ c: count() })
      .from(dmThreads)
      .leftJoin(lo, eq(lo.id, dmThreads.userLo))
      .leftJoin(hi, eq(hi.id, dmThreads.userHi))
      .where(where),
  ]);
  return { rows: rows.map((r) => r.thread), total: total[0]?.c ?? 0 };
}

export const findThread = (id: number): Promise<Thread | null> =>
  first(db.select().from(dmThreads).where(eq(dmThreads.id, id)).limit(1));

export async function threadCountsFor(
  ids: number[]
): Promise<Map<number, { messages: number; deleted: number; reports: number }>> {
  if (!ids.length) return new Map();
  const reported = db
    .select({ targetId: reports.targetId, n: count().as("n") })
    .from(reports)
    .where(and(eq(reports.targetType, "dm"), eq(reports.status, "open")))
    .groupBy(reports.targetId)
    .as("reported");
  const rows = await db
    .select({
      threadId: dmMessages.threadId,
      messages: count(),
      deleted: sql<number>`count(*) filter (where ${dmMessages.deletedAt} is not null)`.mapWith(Number),
      reports: sql<number>`coalesce(sum(${reported.n}), 0)`.mapWith(Number),
    })
    .from(dmMessages)
    .leftJoin(reported, eq(reported.targetId, dmMessages.id))
    .where(inArray(dmMessages.threadId, ids))
    .groupBy(dmMessages.threadId);
  return new Map(rows.map((r) => [r.threadId, { messages: r.messages, deleted: r.deleted, reports: r.reports }]));
}

// The newest "dm.read" entry this admin wrote for the conversation since `since`: their permission to read it.
export const recentRead = (actorId: number, threadId: number, since: number) =>
  first(
    db
      .select({ createdAt: auditLog.createdAt, note: auditLog.note })
      .from(auditLog)
      .where(
        and(
          gte(auditLog.createdAt, since),
          eq(auditLog.actorId, actorId),
          eq(auditLog.action, "dm.read"),
          eq(auditLog.targetType, "dm_thread"),
          eq(auditLog.targetId, threadId)
        )
      )
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
      .limit(1)
  );

export function transcript(threadId: number, before: number, limit: number) {
  const deleter = alias(users, "deleter");
  const reported = db
    .select({ targetId: reports.targetId, n: count().as("n") })
    .from(reports)
    .where(and(eq(reports.targetType, "dm"), eq(reports.status, "open")))
    .groupBy(reports.targetId)
    .as("message_reports");
  return db
    .select({
      id: dmMessages.id,
      senderId: dmMessages.senderId,
      body: dmMessages.body,
      createdAt: dmMessages.createdAt,
      deletedAt: dmMessages.deletedAt,
      deletedBy: dmMessages.deletedBy,
      deleter: deleter.username,
      reports: sql<number>`coalesce(${reported.n}, 0)`.mapWith(Number),
    })
    .from(dmMessages)
    .leftJoin(deleter, eq(deleter.id, dmMessages.deletedBy))
    .leftJoin(reported, eq(reported.targetId, dmMessages.id))
    .where(and(eq(dmMessages.threadId, threadId), lt(dmMessages.id, before)))
    .orderBy(desc(dmMessages.id))
    .limit(limit);
}

export const findMessage = (id: number) =>
  first(
    db
      .select({
        id: dmMessages.id,
        threadId: dmMessages.threadId,
        senderId: dmMessages.senderId,
        deletedAt: dmMessages.deletedAt,
        userLo: dmThreads.userLo,
        userHi: dmThreads.userHi,
      })
      .from(dmMessages)
      .innerJoin(dmThreads, eq(dmThreads.id, dmMessages.threadId))
      .where(eq(dmMessages.id, id))
      .limit(1)
  );

// Returns how many reports were closed.
export async function deleteMessage(
  actor: Actor,
  id: number,
  why: string,
  entry: (closed: number) => AuditEntry
): Promise<number> {
  const { closed, removed } = await transact(async (tx) => {
    const n = await closeReportsTx(tx, "dm", id, "content removed", actor.id, why);
    await auditTx(tx, actor, entry(n));
    return { closed: n, removed: await removeMessageTx(tx, id, actor.id) };
  });
  await announceRemoved([removed]);
  return closed;
}

type FlagStatus = "open" | "resolved" | "all";

export async function listFlags(status: FlagStatus, limit: number, offset: number) {
  const resolver = alias(users, "resolver");
  let where;
  if (status === "open") where = isNull(dmFlags.resolvedAt);
  else if (status === "resolved") where = isNotNull(dmFlags.resolvedAt);
  const [rows, total] = await Promise.all([
    db
      .select({ flag: dmFlags, user: users, resolver: resolver.username })
      .from(dmFlags)
      .innerJoin(users, eq(users.id, dmFlags.userId))
      .leftJoin(resolver, eq(resolver.id, dmFlags.resolvedBy))
      .where(where)
      .orderBy(desc(status === "resolved" ? dmFlags.resolvedAt : dmFlags.createdAt), desc(dmFlags.id))
      .limit(limit)
      .offset(offset),
    db.$count(dmFlags, where),
  ]);
  return { rows, total };
}

export async function threadsStartedByDay(userIds: number[], t: number): Promise<Map<number, number>> {
  if (!userIds.length) return new Map();
  const rows = await db
    .select({ userId: dmThreads.requesterId, total: count() })
    .from(dmThreads)
    .where(and(inArray(dmThreads.requesterId, userIds), gte(dmThreads.createdAt, t - DAY)))
    .groupBy(dmThreads.requesterId);
  return new Map(rows.map((r) => [r.userId, Number(r.total)]));
}

export const findFlag = (id: number) =>
  first(
    db
      .select({
        id: dmFlags.id,
        userId: dmFlags.userId,
        kind: dmFlags.kind,
        detail: dmFlags.detail,
        resolvedAt: dmFlags.resolvedAt,
        username: users.username,
      })
      .from(dmFlags)
      .innerJoin(users, eq(users.id, dmFlags.userId))
      .where(eq(dmFlags.id, id))
      .limit(1)
  );

export async function resolveFlag(id: number, by: number): Promise<void> {
  await db.update(dmFlags).set({ resolvedAt: now(), resolvedBy: by }).where(eq(dmFlags.id, id));
}
