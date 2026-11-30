import { withLoved as withTrackLove } from "../listening/loved";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { trackImage } from "../catalog/art";
import { db } from "../db/client";
import { matches } from "../db/dialect";
import { albums, artists, tags, tracks, userAlbums, userArtists, userTracks, users } from "../db/schema";
import { playcounts, publicCols } from "../users/repo";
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
  const count = sql`(
    SELECT COUNT(*) FROM ${userArtists} WHERE ${userArtists.artistId} = ${artists.id}
  )`;
  const listeners = sql<number>`(${artists.baseListeners} + ${count})`.as("listeners");
  return db.select({ id: artists.id, name: artists.name, image: artists.imageId, listeners }).from(artists);
}

export const artistsById = async (ids: number[]) => inOrder(ids, await artistRows().where(inArray(artists.id, ids)));

export function searchArtists({ term, limit, offset }: Query): Promise<FoundArtist[]> {
  return artistRows()
    .where(matches(artists.nameNorm, like(term)))
    .orderBy(desc(eq(artists.nameNorm, term)), sql`listeners DESC`, artists.id)
    .limit(limit)
    .offset(offset);
}

function albumRows() {
  const listeners = sql<number>`(${albums.baseListeners} + (
    SELECT COUNT(*) FROM ${userAlbums} WHERE ${userAlbums.albumId} = ${albums.id}
  ))`.as("listeners");
  return db
    .select({ id: albums.id, title: albums.title, image: albums.imageId, artist: artists.name, listeners })
    .from(albums)
    .innerJoin(artists, eq(artists.id, albums.artistId));
}

export const albumsById = async (ids: number[]) => inOrder(ids, await albumRows().where(inArray(albums.id, ids)));

export function searchAlbums({ term, limit, offset }: Query): Promise<FoundAlbum[]> {
  return albumRows()
    .where(matches(albums.titleNorm, like(term)))
    .orderBy(desc(eq(albums.titleNorm, term)), sql`listeners DESC`, albums.id)
    .limit(limit)
    .offset(offset);
}

type RankedTrack = Omit<FoundTrack, "playcount" | "loved">;
type PublicTrack = Omit<FoundTrack, "loved">;

function trackRows() {
  const listeners = sql<number>`(${tracks.baseListeners} + (
    SELECT COUNT(*) FROM ${userTracks} WHERE ${userTracks.trackId} = ${tracks.id}
  ))`.as("listeners");
  return db
    .select({
      id: tracks.id,
      title: tracks.title,
      duration: tracks.duration,
      artist: artists.name,
      album: albums.title,
      image: trackImage(),
      listeners,
    })
    .from(tracks)
    .innerJoin(artists, eq(artists.id, tracks.artistId))
    .leftJoin(albums, eq(albums.id, tracks.albumId));
}

export const tracksById = async (ids: number[]) => inOrder(ids, await trackRows().where(inArray(tracks.id, ids)));

export function searchTracks({ term, limit, offset }: Query): Promise<RankedTrack[]> {
  return trackRows()
    .where(matches(tracks.titleNorm, like(term)))
    .orderBy(desc(eq(tracks.titleNorm, term)), sql`listeners DESC`, tracks.id)
    .limit(limit)
    .offset(offset);
}

export async function trackPlaycounts(page: RankedTrack[]): Promise<PublicTrack[]> {
  const ids = page.filter((row) => row.id > 0).map((row) => row.id);
  const plays = sql`(
    SELECT SUM(${userTracks.plays}) FROM ${userTracks} WHERE ${userTracks.trackId} = ${tracks.id}
  )`;
  const rows = ids.length
    ? await db
        .select({
          id: tracks.id,
          playcount: sql<number>`(${tracks.basePlaycount} + COALESCE(${plays}, 0))`,
        })
        .from(tracks)
        .where(inArray(tracks.id, ids))
    : [];
  const counts = new Map(rows.map((row) => [row.id, row.playcount]));
  return page.map((row) => ({ ...row, playcount: counts.get(row.id) ?? 0 }));
}

export const withLoved = (page: PublicTrack[], viewerId?: number): Promise<FoundTrack[]> =>
  withTrackLove(page, viewerId, "id");

export function searchTags({ term, limit, offset }: Query): Promise<TagCount[]> {
  return db
    .select({ name: tags.name, count: tags.useCount })
    .from(tags)
    .where(matches(tags.nameNorm, like(term)))
    .orderBy(desc(tags.useCount), tags.id)
    .limit(limit)
    .offset(offset);
}

export async function searchUsers({ term, limit, offset }: Query): Promise<FoundUser[]> {
  const realname = sql`lower(${users.realname})`;
  const pattern = like(term);
  const named = or(matches(users.usernameNorm, pattern), matches(realname, pattern));
  const exact = or(eq(users.usernameNorm, term), eq(realname, term));
  const rows = await db
    .select({ ...publicCols, privateListening: users.privateListening })
    .from(users)
    .where(and(named, eq(users.banned, false)))
    .orderBy(desc(sql`coalesce(${exact}, false)`), users.id)
    .limit(limit)
    .offset(offset);

  const counts = await playcounts(rows.filter((row) => !row.privateListening).map((row) => row.id));
  return withCosmetics(rows.map(({ privateListening, ...row }) => ({ ...row, playcount: counts.get(row.id) ?? 0 })));
}
