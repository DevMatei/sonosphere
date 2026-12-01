import { withLoved } from "../listening/loved";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { trackImage } from "../catalog/art";
import { db } from "../db/client";
import { albums, artists, taggings, tracks, userTracks } from "../db/schema";
import type { StationTrack } from "../../shared/stations";

export async function randomPlays(userId: number, viewerId: number, sample: number): Promise<StationTrack[]> {
  const favoriteLimit = Math.max(sample * 4, 32);
  // Weighted sample over a bounded candidate set: the most-played tallies plus random windows of the track ID index.
  const picked = sql`(
    WITH favorites AS MATERIALIZED (
      SELECT track_id, plays FROM ${userTracks}
      WHERE user_id = ${userId} AND plays > 0
      ORDER BY plays DESC LIMIT ${favoriteLimit}
    ),
    bounds AS (
      SELECT min(track_id) AS lo, max(track_id) AS hi FROM ${userTracks}
      WHERE user_id = ${userId}
    ),
    starts AS MATERIALIZED (
      SELECT lo + (random() * GREATEST(hi - lo, 0))::int AS track_id, random() < 0.5 AS forward
      FROM bounds CROSS JOIN generate_series(1, 24)
      WHERE lo IS NOT NULL
    ),
    candidates AS (
      SELECT track_id, plays FROM favorites
      UNION ALL
      SELECT nearby.track_id, nearby.plays
      FROM starts CROSS JOIN LATERAL (
        (SELECT track_id, plays FROM ${userTracks}
         WHERE user_id = ${userId} AND track_id >= starts.track_id
         ORDER BY track_id LIMIT 32)
        UNION ALL
        (SELECT track_id, plays FROM ${userTracks}
         WHERE user_id = ${userId} AND track_id <= starts.track_id
         ORDER BY track_id DESC LIMIT 32)
      ) nearby
      WHERE nearby.plays > 0
    )
    SELECT track_id FROM candidates
    GROUP BY track_id, plays
    ORDER BY -ln(1 - random()) / plays
    LIMIT ${sample}
  ) picked`;
  const page = await db
    .select({
      id: tracks.id,
      title: tracks.title,
      duration: tracks.duration,
      artistId: artists.id,
      artist: artists.name,
      album: albums.title,
      image: trackImage(),
    })
    .from(picked)
    .innerJoin(tracks, eq(tracks.id, sql`picked.track_id`))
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
