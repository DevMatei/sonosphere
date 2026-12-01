import { and, asc, eq, isNotNull, isNull, lte, not, or, sql, type SQL } from "drizzle-orm";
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
    WITH candidates(id, registered_at) AS (VALUES ${values}),
    candidate_ids AS (SELECT DISTINCT id FROM candidates),
    listening_days AS (
      SELECT candidate.id, candidate.registered_at,
        LEAST(COUNT(DISTINCT ${scrobbles.playedAt} / 86400), ${LISTENING_DAYS})::integer AS total
      FROM candidates AS candidate
      JOIN ${scrobbles} ON ${scrobbles.userId} = candidate.id
        AND ${scrobbles.playedAt} >= candidate.registered_at
      WHERE ${scrobbles.source} <> 'import'
      GROUP BY candidate.id, candidate.registered_at
    ),
    trusted_followers AS (
      SELECT ${follows.followeeId} AS id, COUNT(*)::integer AS total
      FROM ${follows}
      JOIN candidate_ids ON candidate_ids.id = ${follows.followeeId}
      WHERE ${trusted(sql`${follows.followerId}`)}
      GROUP BY ${follows.followeeId}
    ),
    loves AS (
      SELECT ${lovedTracks.userId} AS id, COUNT(*)::integer AS total
      FROM ${lovedTracks}
      JOIN candidate_ids ON candidate_ids.id = ${lovedTracks.userId}
      GROUP BY ${lovedTracks.userId}
    ),
    incoming_blocks AS (
      SELECT ${blocks.blockedId} AS id, COUNT(*)::integer AS total
      FROM ${blocks}
      JOIN candidate_ids ON candidate_ids.id = ${blocks.blockedId}
      GROUP BY ${blocks.blockedId}
    ),
    incoming_reports AS (
      SELECT id, COUNT(*)::integer AS total
      FROM (
        SELECT candidate_ids.id
        FROM candidate_ids
        JOIN ${reports} ON ${reports.targetType} = 'user' AND ${reports.targetId} = candidate_ids.id
        WHERE ${reports.outcome} <> 'dismissed'
        UNION ALL
        SELECT candidate_ids.id
        FROM candidate_ids
        JOIN ${dmMessages} ON ${dmMessages.senderId} = candidate_ids.id
        JOIN ${reports} ON ${reports.targetType} = 'dm' AND ${reports.targetId} = ${dmMessages.id}
        WHERE ${reports.outcome} <> 'dismissed'
      ) AS report_targets
      GROUP BY id
    ),
    flags AS (
      SELECT ${dmFlags.userId} AS id, COUNT(*)::integer AS total
      FROM ${dmFlags}
      JOIN candidate_ids ON candidate_ids.id = ${dmFlags.userId}
      GROUP BY ${dmFlags.userId}
    )
    SELECT candidate.id AS "userId", threads.*,
      COALESCE(listening_days.total, 0) AS "listeningDays",
      COALESCE(trusted_followers.total, 0) AS "trustedFollowers",
      COALESCE(loves.total, 0) AS loved,
      COALESCE(incoming_blocks.total, 0) AS "blockedBy",
      COALESCE(incoming_reports.total, 0) AS reported,
      COALESCE(flags.total, 0) AS flagged
    FROM candidates AS candidate
    LEFT JOIN listening_days ON listening_days.id = candidate.id
      AND listening_days.registered_at = candidate.registered_at
    LEFT JOIN trusted_followers ON trusted_followers.id = candidate.id
    LEFT JOIN loves ON loves.id = candidate.id
    LEFT JOIN incoming_blocks ON incoming_blocks.id = candidate.id
    LEFT JOIN incoming_reports ON incoming_reports.id = candidate.id
    LEFT JOIN flags ON flags.id = candidate.id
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
export function probationDue(registeredBefore: number, limit: number): Promise<User[]> {
  const eligible = and(
    sql`NOT ${staffSql(sql`${users.id}`)}`,
    eq(users.banned, false),
    lte(users.registeredAt, registeredBefore)
  );
  const unchecked = db
    .select({ id: users.id, checkedAt: userTrust.checkedAt })
    .from(users)
    .leftJoin(userTrust, eq(userTrust.userId, users.id))
    .where(
      and(
        eligible,
        isNull(userTrust.checkedAt),
        isNull(userTrust.clearedAt),
        or(isNull(userTrust.held), not(userTrust.held))
      )
    )
    .orderBy(asc(users.id))
    .limit(limit);

  const checked = db
    .select({ id: userTrust.userId, checkedAt: userTrust.checkedAt })
    .from(userTrust)
    .innerJoin(users, eq(users.id, userTrust.userId))
    .where(and(eligible, isNotNull(userTrust.checkedAt), isNull(userTrust.clearedAt), not(userTrust.held)))
    .orderBy(asc(userTrust.checkedAt), asc(userTrust.userId))
    .limit(limit);

  const candidates = unchecked.unionAll(checked).as("candidates");
  return db
    .select({ user: users })
    .from(candidates)
    .innerJoin(users, eq(users.id, candidates.id))
    .orderBy(sql`${candidates.checkedAt} ASC NULLS FIRST`, asc(candidates.id))
    .limit(limit)
    .then((rows) => rows.map((r) => r.user));
}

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

export const probationSql = probationFor(staffSql(sql`${users.id}`), sql`${users}.${sql.identifier("id")}`);
import { staffSql } from "../access/sql";
