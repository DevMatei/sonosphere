import { withLoved } from "../listening/loved";
import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { trackImage } from "../catalog/art";
import { db } from "../db/client";
import { albums, artists, taggings, tracks, userTracks } from "../db/schema";
import type { StationTrack } from "../../shared/stations";

// A weighted sample of the user's tallies (keys -ln(u)/plays), so what they play most turns up most without sorting every scrobble.
export async function randomPlays(userId: number, viewerId: number, sample: number): Promise<StationTrack[]> {
  const picked = db
    .select({ trackId: userTracks.trackId })
    .from(userTracks)
    .where(and(eq(userTracks.userId, userId), gt(userTracks.plays, 0)))
    .orderBy(sql`-ln(random()) / ${userTracks.plays}`)
    .limit(sample)
    .as("x");
  const page = await db
    .select({
      id: tracks.id,
      title: tracks.title,
      duration: tracks.duration,
      artist: artists.name,
      album: albums.title,
      image: trackImage(),
    })
    .from(picked)
    .innerJoin(tracks, eq(tracks.id, picked.trackId))
    .innerJoin(artists, eq(artists.id, tracks.artistId))
    .leftJoin(albums, eq(albums.id, tracks.albumId));
  return withLoved(page, viewerId, "id");
}

type ArtistTrack = StationTrack & { artistId: number };
type Ranked = Omit<ArtistTrack, "loved"> & { rn: number };

export async function popularTracks(artistIds: number[], viewerId: number, pool: number): Promise<ArtistTrack[]> {
  // raw SQL: the builder cannot select from a ROW_NUMBER() subquery with these column names
  const rows = await db.execute<Ranked>(sql`SELECT * FROM (
    SELECT ${tracks.id} id, ${tracks.title} title, ${tracks.duration} duration, ${artists.name} artist, ${albums.title} album, ${trackImage()} image,
      ${tracks.artistId} "artistId",
      ROW_NUMBER() OVER (PARTITION BY ${tracks.artistId} ORDER BY ${tracks.baseListeners} DESC, ${tracks.basePlaycount} DESC, ${tracks.id}) rn
    FROM ${tracks} JOIN ${artists} ON ${artists.id} = ${tracks.artistId} LEFT JOIN ${albums} ON ${albums.id} = ${tracks.albumId}
    WHERE ${inArray(tracks.artistId, artistIds)}) ranked WHERE rn <= ${pool}`);
  return withLoved(
    rows.map(({ rn, ...track }) => track),
    viewerId,
    "id"
  );
}

export async function taggedArtists(tagId: number, limit: number): Promise<number[]> {
  const rows = await db
    .select({ id: taggings.itemId })
    .from(taggings)
    .where(and(eq(taggings.tagId, tagId), eq(taggings.itemType, "artist")))
    .groupBy(taggings.itemId)
    .orderBy(desc(sql`SUM(${taggings.weight})`))
    .limit(limit);
  return rows.map((r) => r.id);
}
