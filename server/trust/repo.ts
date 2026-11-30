import { and, asc, eq, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { db } from "../db/client";
import {
  blocks,
  dmFlags,
  dmMessages,
  dmThreads,
  follows,
  lovedTracks,
  reports,
  scrobbles,
  users,
  userTrust,
} from "../db/schema";
import { first } from "../util";
import type { User } from "../users/repo";

export const LISTENING_DAYS = 10;

export type Trust = typeof userTrust.$inferSelect;
export type Signals = {
  listeningDays: number;
  trustedFollowers: number;
  acceptedRequests: number;
  reachedOut: number;
  loved: number;
  declined: number;
  blockedBy: number;
  reported: number;
  flagged: number;
};

export const trustOf = (userId: number): Promise<Trust | null> =>
  first(db.select().from(userTrust).where(eq(userTrust.userId, userId)).limit(1));

const trusted = (id: SQL) =>
  sql`EXISTS (SELECT 1 FROM ${users} tu LEFT JOIN ${userTrust} tt ON tt.user_id = tu.id
    WHERE tu.id = ${id} AND NOT tu.banned AND (tu.is_admin OR tt.cleared_at IS NOT NULL))`;

export async function signals(u: User): Promise<Signals> {
  const [row] = await signalsFor([u]);
  return row;
}

export async function signalsFor(batch: User[]): Promise<(Signals & { userId: number })[]> {
  if (batch.length === 0) return [];
  const values = sql.join(
    batch.map((u) => sql`(${u.id}::integer, ${u.registeredAt}::integer)`),
    sql`, `
  );
  const other = sql`CASE WHEN ${dmThreads.userLo} = candidate.id THEN ${dmThreads.userHi} ELSE ${dmThreads.userLo} END`;

  return db.execute<Signals & { userId: number }>(sql`
    SELECT candidate.id AS "userId", threads.*,
      (SELECT COUNT(*)::integer FROM (
         SELECT DISTINCT ${scrobbles.playedAt} / 86400 AS day FROM ${scrobbles}
         WHERE ${scrobbles.userId} = candidate.id AND ${scrobbles.source} <> 'import'
           AND ${scrobbles.playedAt} >= candidate.registered_at
         LIMIT ${LISTENING_DAYS}
       ) AS days) AS "listeningDays",
      (SELECT COUNT(*)::integer FROM ${follows}
       WHERE ${follows.followeeId} = candidate.id AND ${trusted(sql`${follows.followerId}`)}) AS "trustedFollowers",
      (SELECT COUNT(*)::integer FROM ${lovedTracks} WHERE ${lovedTracks.userId} = candidate.id) AS loved,
      (SELECT COUNT(*)::integer FROM ${blocks} WHERE ${blocks.blockedId} = candidate.id) AS "blockedBy",
      (SELECT COUNT(*)::integer FROM ${reports} WHERE ${reports.outcome} <> 'dismissed' AND (
        (${reports.targetType} = 'user' AND ${reports.targetId} = candidate.id)
        OR (${reports.targetType} = 'dm' AND ${reports.targetId} IN (
          SELECT ${dmMessages.id} FROM ${dmMessages} WHERE ${dmMessages.senderId} = candidate.id
        ))
      )) AS reported,
      (SELECT COUNT(*)::integer FROM ${dmFlags} WHERE ${dmFlags.userId} = candidate.id) AS flagged
    FROM (VALUES ${values}) AS candidate(id, registered_at)
    CROSS JOIN LATERAL (
      SELECT
        (COUNT(*) FILTER (WHERE ${dmThreads.requesterId} = candidate.id
          AND ${dmThreads.status} = 'active' AND ${trusted(other)}))::integer AS "acceptedRequests",
        (COUNT(*) FILTER (WHERE ${dmThreads.requesterId} <> candidate.id
          AND ${trusted(sql`${dmThreads.requesterId}`)}))::integer AS "reachedOut",
        (COUNT(*) FILTER (WHERE ${dmThreads.requesterId} = candidate.id
          AND ${dmThreads.status} = 'declined'))::integer AS declined
      FROM ${dmThreads}
      WHERE ${dmThreads.userLo} = candidate.id OR ${dmThreads.userHi} = candidate.id
    ) AS threads
  `);
}

// Accounts old enough to leave probation, least recently checked first.
export const probationDue = (registeredBefore: number, limit: number): Promise<User[]> =>
  db
    .select({ user: users })
    .from(users)
    .leftJoin(userTrust, eq(userTrust.userId, users.id))
    .where(
      and(
        isNull(userTrust.clearedAt),
        or(isNull(userTrust.held), eq(userTrust.held, false)),
        eq(users.isAdmin, false),
        eq(users.banned, false),
        lte(users.registeredAt, registeredBefore)
      )
    )
    .orderBy(sql`${userTrust.checkedAt} ASC NULLS FIRST`, asc(users.id))
    .limit(limit)
    .then((rows) => rows.map((r) => r.user));

export async function saveTrust(userId: number, row: Partial<Omit<Trust, "userId">>): Promise<void> {
  await db
    .insert(userTrust)
    .values({ userId, ...row })
    .onConflictDoUpdate({ target: userTrust.userId, set: row });
}

export async function reviewTrust(
  reviews: { userId: number; score: number }[],
  at: number,
  needed: number
): Promise<void> {
  if (reviews.length === 0) return;
  const rows = reviews.map(({ userId, score }) => ({
    userId,
    score,
    checkedAt: at,
    clearedAt: score >= needed ? at : null,
  }));
  rows.sort((a, b) => a.userId - b.userId);
  await db
    .insert(userTrust)
    .values(rows)
    .onConflictDoUpdate({
      target: userTrust.userId,
      set: {
        score: sql`excluded.score`,
        checkedAt: sql`excluded.checked_at`,
        clearedAt: sql`CASE WHEN ${userTrust.held} THEN ${userTrust.clearedAt}
        ELSE COALESCE(${userTrust.clearedAt}, excluded.cleared_at) END`,
      },
      setWhere: or(isNull(userTrust.checkedAt), lte(userTrust.checkedAt, at)),
    });
}

export const probationFor = (isAdmin: SQL, userId: SQL) => sql<boolean>`NOT ${isAdmin} AND NOT EXISTS (
  SELECT 1 FROM ${userTrust} WHERE ${userTrust.userId} = ${userId}
    AND (${userTrust.held} OR ${userTrust.clearedAt} IS NOT NULL))`;

export const probationSql = probationFor(sql`${users.isAdmin}`, sql`${users}.${sql.identifier("id")}`);
