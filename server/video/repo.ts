import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db/client";
import { videoCache } from "../db/schema";
import { first, now } from "../util";

// videoId holds the ids found, comma separated, or null when the search found nothing.
export type CachedLookup = { videoId: string | null; fetchedAt: number };

const same = (seen: CachedLookup) =>
  and(
    eq(videoCache.fetchedAt, seen.fetchedAt),
    seen.videoId === null ? isNull(videoCache.videoId) : eq(videoCache.videoId, seen.videoId)
  );
const keyAnd = (key: string, seen: CachedLookup) => and(eq(videoCache.key, key), same(seen));

export const cached = (key: string): Promise<CachedLookup | null> =>
  first(
    db
      .select({ videoId: videoCache.videoId, fetchedAt: videoCache.fetchedAt })
      .from(videoCache)
      .where(eq(videoCache.key, key))
      .limit(1)
  );

/** False when a newer cache entry won the race. */
export async function remember(key: string, videoIds: string[], seen: CachedLookup | null): Promise<boolean> {
  const row = { videoId: videoIds.join(",") || null, fetchedAt: now() };
  if (!seen) {
    const rows = await db
      .insert(videoCache)
      .values({ key, ...row })
      .onConflictDoNothing()
      .returning({ key: videoCache.key });
    return rows.length > 0;
  }
  const rows = await db.update(videoCache).set(row).where(keyAnd(key, seen)).returning({ key: videoCache.key });
  return rows.length > 0;
}

export async function replace(key: string, videoIds: string[], seen: CachedLookup): Promise<void> {
  await db
    .update(videoCache)
    .set({ videoId: videoIds.join(",") })
    .where(keyAnd(key, seen));
}

export async function forget(key: string, seen: CachedLookup): Promise<void> {
  await db.delete(videoCache).where(keyAnd(key, seen));
}
