import { and, asc, desc, eq, gte, isNotNull, lte, sql } from "drizzle-orm";
import { db } from "../db/client";
import { albums, artists, notifications, recDislikes, userArtists, users } from "../db/schema";
import { NEW_RELEASE } from "../../shared/releases";

// enough plays that the artist is one they listen to, not one track that came up once
export const LISTENER_PLAYS = 10;
// enough plays that a new album is worth a notification
export const FAN_PLAYS = 25;

const fullDate = sql`length(${albums.releaseDate}) = 10`;
const notSingle = sql`coalesce(${albums.releaseType}, '') <> 'single'`;

/** Albums and EPs of artists the user listens to, released between the two "YYYY-MM-DD" days. */
export function releasesFor(userId: number, from: string, to: string, order: "asc" | "desc", limit: number) {
  return db
    .select({
      id: albums.id,
      artistId: albums.artistId,
      title: albums.title,
      artist: artists.name,
      image: albums.imageId,
      releaseDate: sql<string>`${albums.releaseDate}`,
      releaseType: albums.releaseType,
    })
    .from(userArtists)
    .innerJoin(albums, eq(albums.artistId, userArtists.artistId))
    .innerJoin(artists, eq(artists.id, userArtists.artistId))
    .where(
      and(
        eq(userArtists.userId, userId),
        gte(userArtists.plays, LISTENER_PLAYS),
        isNotNull(albums.releaseDate),
        fullDate,
        gte(albums.releaseDate, from),
        lte(albums.releaseDate, to),
        notSingle
      )
    )
    .orderBy(
      order === "asc" ? asc(albums.releaseDate) : desc(albums.releaseDate),
      desc(userArtists.plays),
      asc(albums.id)
    )
    .limit(limit);
}

/** Artists with a MusicBrainz id that recently active listeners play, whose discography is oldest. */
export async function dueArtists(staleBefore: number, activeSince: number, limit: number) {
  return db.execute<{ id: number; mbid: string }>(sql`
    SELECT a.id, a.mbid FROM ${artists} a
    WHERE a.mbid IS NOT NULL
      AND (a.discog_at IS NULL OR a.discog_at < ${staleBefore})
      AND a.id IN (
        SELECT ua.artist_id FROM ${userArtists} ua JOIN ${users} u ON u.id = ua.user_id
        WHERE ua.plays >= ${LISTENER_PLAYS} AND u.seen_at > ${activeSince} AND NOT u.banned)
    ORDER BY a.discog_at NULLS FIRST, a.id
    LIMIT ${limit}`);
}

export async function markDiscography(artistId: number, at: number): Promise<void> {
  await db.update(artists).set({ discogAt: at }).where(eq(artists.id, artistId));
}

/**
 * Marks albums and EPs released between the two days as announced, and notifies each artist's fans
 * who haven't waved the artist away. Returns the stored notifications.
 */
export async function announce(from: string, today: string, at: number, limit: number) {
  return db.execute<typeof notifications.$inferSelect>(sql`
    WITH due AS (
      UPDATE ${albums} SET announced_at = ${at}
      WHERE id IN (
        SELECT al.id FROM ${albums} al
        WHERE al.release_date IS NOT NULL AND al.announced_at IS NULL
          AND al.release_date >= ${from} AND al.release_date <= ${today}
          AND length(al.release_date) = 10 AND coalesce(al.release_type, '') <> 'single'
        ORDER BY al.release_date, al.id
        LIMIT ${limit})
      RETURNING id, artist_id, title
    )
    INSERT INTO ${notifications} (user_id, type, actor_id, data, created_at)
    SELECT ua.user_id, ${NEW_RELEASE}, NULL,
      json_build_object('albumId', due.id, 'title', due.title, 'artist', ar.name)::text, ${at}
    FROM due
    JOIN ${artists} ar ON ar.id = due.artist_id
    JOIN ${userArtists} ua ON ua.artist_id = due.artist_id AND ua.plays >= ${FAN_PLAYS}
    JOIN ${users} u ON u.id = ua.user_id AND NOT u.banned
    WHERE NOT EXISTS (
      SELECT 1 FROM ${recDislikes} d WHERE d.user_id = ua.user_id AND d.kind = 'artist' AND d.artist_id = due.artist_id)
    RETURNING id, user_id AS "userId", type, actor_id AS "actorId", owner_id AS "ownerId", data, read,
      created_at AS "createdAt"`);
}
