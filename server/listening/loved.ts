import { and, eq, exists, inArray, sql } from "drizzle-orm";
import { db } from "../db/client";
import { flag } from "../db/dialect";
import { lovedTracks, tracks } from "../db/schema";

/** A correlated `1`/`0` love flag on `tracks.id`, for folding into a page query. */
export function lovedBy(viewerId: number | undefined) {
  if (!viewerId) return sql<number>`0`;
  const loved = db
    .select({ one: sql`1` })
    .from(lovedTracks)
    .where(and(eq(lovedTracks.userId, viewerId), eq(lovedTracks.trackId, tracks.id)));
  return flag(exists(loved));
}

export async function withLoved<K extends string, T extends Record<K, number>>(
  rows: T[],
  viewerId: number | undefined,
  trackKey: K
) {
  if (!viewerId || !rows.length) return rows.map((row) => ({ ...row, loved: 0 }));

  const ids = [...new Set(rows.map((row) => row[trackKey]))];
  const loves = await db
    .select({ id: lovedTracks.trackId })
    .from(lovedTracks)
    .where(and(eq(lovedTracks.userId, viewerId), inArray(lovedTracks.trackId, ids)));
  const mine = new Set(loves.map(({ id }) => id));
  return rows.map((row) => ({ ...row, loved: mine.has(row[trackKey]) ? 1 : 0 }));
}
