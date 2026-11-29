import { and, eq, isNull, type SQL } from "drizzle-orm";
import type { Tx } from "../db/client";
import { artists } from "../db/schema";

export async function artistIdByMbid(tx: Tx, mbid: string) {
  const [row] = await tx.select({ id: artists.id }).from(artists).where(eq(artists.mbid, mbid));
  return row?.id;
}

export async function updateArtistMbid(
  tx: Tx,
  id: number,
  set: { mbid: string; spotifyId?: string; metaAt?: number | null; wdAt?: number },
  expected: SQL = isNull(artists.mbid)
): Promise<boolean> {
  // Roll back only the claim when the unique index chooses another transaction's artist.
  try {
    const rows = await tx.transaction((sp) =>
      sp
        .update(artists)
        .set(set)
        .where(and(eq(artists.id, id), expected))
        .returning({ id: artists.id })
    );
    return rows.length > 0;
  } catch (error) {
    const cause = error instanceof Error ? error.cause : undefined;
    const pg = (cause ?? error) as { code?: string; constraint_name?: string };
    if (pg?.code === "23505" && pg.constraint_name === "artists_mbid_unique") return false;
    throw error;
  }
}
