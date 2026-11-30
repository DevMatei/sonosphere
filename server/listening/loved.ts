import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db/client";
import { lovedTracks } from "../db/schema";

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
