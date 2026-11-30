import { withLoved } from "../listening/loved";
import { and, desc, eq } from "drizzle-orm";
import { trackImage } from "../catalog/art";
import { db } from "../db/client";
import { albums, artists, obsessions, tracks } from "../db/schema";
import { now } from "../util";
import type { Obsession } from "../../shared/obsessions";

export async function obsessionsOf(userId: number, viewerId = 0, limit = 50, offset = 0): Promise<Obsession[]> {
  const page = await db
    .select({
      id: obsessions.id,
      comment: obsessions.comment,
      createdAt: obsessions.createdAt,
      trackId: tracks.id,
      title: tracks.title,
      duration: tracks.duration,
      artist: artists.name,
      album: albums.title,
      image: trackImage(),
    })
    .from(obsessions)
    .innerJoin(tracks, eq(tracks.id, obsessions.trackId))
    .innerJoin(artists, eq(artists.id, tracks.artistId))
    .leftJoin(albums, eq(albums.id, tracks.albumId))
    .where(eq(obsessions.userId, userId))
    .orderBy(desc(obsessions.createdAt), desc(obsessions.id))
    .limit(limit)
    .offset(offset);
  return withLoved(page, viewerId, "trackId");
}

export const obsessionCount = (userId: number): Promise<number> => db.$count(obsessions, eq(obsessions.userId, userId));

export async function addObsession(userId: number, trackId: number, comment: string): Promise<number> {
  const [row] = await db
    .insert(obsessions)
    .values({ userId, trackId, comment, createdAt: now() })
    .returning({ id: obsessions.id });
  if (!row) throw new Error("Obsession was not saved");
  return row.id;
}

/** Only the comment changes, so the entry keeps its place and date. False when it isn't theirs. */
export async function editObsession(id: number, userId: number, comment: string): Promise<boolean> {
  const rows = await db
    .update(obsessions)
    .set({ comment })
    .where(and(eq(obsessions.id, id), eq(obsessions.userId, userId)))
    .returning({ id: obsessions.id });
  return rows.length > 0;
}

export async function removeObsession(id: number, userId: number): Promise<void> {
  await db.delete(obsessions).where(and(eq(obsessions.id, id), eq(obsessions.userId, userId)));
}
