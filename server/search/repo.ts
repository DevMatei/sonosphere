import { and, desc, eq, exists, inArray, or, sql } from "drizzle-orm";
import { trackImage } from "../catalog/art";
import { db } from "../db/client";
import { flag, matches } from "../db/dialect";
import {
  albums,
  artists,
  lovedTracks,
  taggings,
  tags,
  tracks,
  userAlbums,
  userArtists,
  userTracks,
  users,
} from "../db/schema";
import { publicCols } from "../users/repo";
import { withCosmetics } from "../users/appearance";
import { like } from "../util";
import type { FoundAlbum, FoundArtist, FoundTrack, FoundUser } from "../../shared/search";
import type { TagCount } from "../../shared/tags";

// `term` is already normalised.
type Query = { term: string; limit: number; offset: number };

// rows found by the search index, in its order
const inOrder = <T extends { id: number }>(ids: number[], rows: T[]) => {
  const at = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => at.get(id) ?? []);
};

function artistRows() {
  const listeners = sql<number>`(COUNT(${userArtists.artistId}) + ${artists.baseListeners})`.as("listeners");
  const rows = db
    .select({ id: artists.id, name: artists.name, image: artists.imageId, listeners })
    .from(artists)
    .leftJoin(userArtists, eq(userArtists.artistId, artists.id))
    .groupBy(artists.id)
    .$dynamic();
  return { rows, listeners };
}

export const artistsById = async (ids: number[]) =>
  inOrder(ids, await artistRows().rows.where(inArray(artists.id, ids)));

export function searchArtists({ term, limit, offset }: Query): Promise<FoundArtist[]> {
  const { rows, listeners } = artistRows();
  return rows
    .where(matches(artists.nameNorm, like(term)))
    .orderBy(desc(eq(artists.nameNorm, term)), desc(listeners), artists.id)
    .limit(limit)
    .offset(offset);
}

function albumRows() {
  const listeners = sql<number>`(COUNT(${userAlbums.albumId}) + ${albums.baseListeners})`.as("listeners");
  const rows = db
    .select({ id: albums.id, title: albums.title, image: albums.imageId, artist: artists.name, listeners })
    .from(albums)
    .innerJoin(artists, eq(artists.id, albums.artistId))
    .leftJoin(userAlbums, eq(userAlbums.albumId, albums.id))
    .groupBy(albums.id, artists.id)
    .$dynamic();
  return { rows, listeners };
}

export const albumsById = async (ids: number[]) => inOrder(ids, await albumRows().rows.where(inArray(albums.id, ids)));

export function searchAlbums({ term, limit, offset }: Query): Promise<FoundAlbum[]> {
  const { rows, listeners } = albumRows();
  return rows
    .where(matches(albums.titleNorm, like(term)))
    .orderBy(desc(eq(albums.titleNorm, term)), desc(listeners), albums.id)
    .limit(limit)
    .offset(offset);
}

function trackRows(viewerId: number) {
  const loved = db
    .select({ one: sql`1` })
    .from(lovedTracks)
    .where(and(eq(lovedTracks.userId, viewerId), eq(lovedTracks.trackId, tracks.id)));
  const listeners = sql<number>`(COUNT(${userTracks.trackId}) + ${tracks.baseListeners})`.as("listeners");
  const rows = db
    .select({
      id: tracks.id,
      title: tracks.title,
      duration: tracks.duration,
      artist: artists.name,
      album: albums.title,
      image: trackImage(),
      listeners,
      playcount: sql<number>`(COALESCE(SUM(${userTracks.plays}), 0) + ${tracks.basePlaycount})`.as("playcount"),
      loved: flag(exists(loved)),
    })
    .from(tracks)
    .innerJoin(artists, eq(artists.id, tracks.artistId))
    .leftJoin(albums, eq(albums.id, tracks.albumId))
    .leftJoin(userTracks, eq(userTracks.trackId, tracks.id))
    .groupBy(tracks.id, artists.id, albums.id)
    .$dynamic();
  return { rows, listeners };
}

export const tracksById = async (ids: number[], viewerId: number) =>
  inOrder(ids, await trackRows(viewerId).rows.where(inArray(tracks.id, ids)));

export function searchTracks({ term, limit, offset }: Query, viewerId: number): Promise<FoundTrack[]> {
  const { rows, listeners } = trackRows(viewerId);
  return rows
    .where(matches(tracks.titleNorm, like(term)))
    .orderBy(desc(eq(tracks.titleNorm, term)), desc(listeners), tracks.id)
    .limit(limit)
    .offset(offset);
}

export function searchTags({ term, limit, offset }: Query): Promise<TagCount[]> {
  const uses = sql<number>`COUNT(${taggings.tagId})`.mapWith(Number).as("count");
  return db
    .select({ name: tags.name, count: uses })
    .from(tags)
    .leftJoin(taggings, eq(taggings.tagId, tags.id))
    .where(matches(tags.nameNorm, like(term)))
    .groupBy(tags.id)
    .orderBy(desc(uses), tags.id)
    .limit(limit)
    .offset(offset);
}

export async function searchUsers({ term, limit, offset }: Query): Promise<FoundUser[]> {
  const playcount = sql<number>`COALESCE(SUM(${userTracks.plays}), 0)`.as("playcount");
  const named = or(matches(users.usernameNorm, like(term)), matches(sql`lower(${users.realname})`, like(term)));
  const rows = await db
    .select({ ...publicCols, playcount })
    .from(users)
    .leftJoin(userTracks, and(eq(userTracks.userId, users.id), eq(users.privateListening, false)))
    .where(and(named, eq(users.banned, false)))
    .groupBy(users.id)
    .orderBy(desc(playcount), users.id)
    .limit(limit)
    .offset(offset);
  return withCosmetics(rows);
}
