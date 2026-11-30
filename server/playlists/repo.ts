import { withLoved } from "../listening/loved";
import { and, asc, count, desc, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import { trackImage } from "../catalog/art";
import { db, transact, type Tx } from "../db/client";
import { matches } from "../db/dialect";
import { albums, artists, playlists, playlistTracks, tracks, users } from "../db/schema";
import { first, like, now } from "../util";
import type { PlaylistCard, PlaylistTrack } from "../../shared/playlists";
import { fail, missing } from "../http";

const PLAYLIST_MAX = 1000;

export type Playlist = typeof playlists.$inferSelect;
type PlaylistWithOwner = Playlist & { owner: string; banned: boolean };

function playlistFilter(userId: number, search: string) {
  return and(eq(playlists.userId, userId), search ? matches(playlists.title, like(search)) : undefined);
}

export async function playlistCount(userId: number, search: string): Promise<number> {
  const [r] = await db.select({ n: count() }).from(playlists).where(playlistFilter(userId, search));
  return r?.n ?? 0;
}

export async function playlistsOf(
  userId: number,
  limit: number,
  offset: number,
  search: string
): Promise<{ items: PlaylistCard[]; total: number }> {
  const rows = await db
    .select({
      id: playlists.id,
      title: playlists.title,
      description: playlists.description,
      createdAt: playlists.createdAt,
      trackCount: playlists.trackCount,
      total: sql<number>`count(*) over ()`.mapWith(Number),
    })
    .from(playlists)
    .where(playlistFilter(userId, search))
    .orderBy(desc(playlists.createdAt), desc(playlists.id))
    .limit(limit)
    .offset(offset);
  const total = rows[0]?.total ?? (offset ? await playlistCount(userId, search) : 0);
  const ids = rows.map((row) => row.id);
  const covers = ids.length
    ? await db
        .selectDistinctOn([playlistTracks.playlistId], {
          playlistId: playlistTracks.playlistId,
          image: trackImage(),
        })
        .from(playlistTracks)
        .innerJoin(tracks, eq(tracks.id, playlistTracks.trackId))
        .innerJoin(artists, eq(artists.id, tracks.artistId))
        .leftJoin(albums, eq(albums.id, tracks.albumId))
        .where(inArray(playlistTracks.playlistId, ids))
        .orderBy(playlistTracks.playlistId, asc(playlistTracks.position))
    : [];
  const imageById = new Map(covers.map((row) => [row.playlistId, row.image]));
  return {
    items: rows.map(({ total: _total, ...row }) => ({ ...row, image: imageById.get(row.id) ?? null })),
    total,
  };
}

export const findPlaylist = (id: number): Promise<PlaylistWithOwner | null> =>
  first(
    db
      .select({ ...getTableColumns(playlists), owner: users.username, banned: users.banned })
      .from(playlists)
      .innerJoin(users, eq(users.id, playlists.userId))
      .where(eq(playlists.id, id))
      .limit(1)
  );

export const findOwnPlaylist = (id: number, userId: number): Promise<Playlist | null> =>
  first(
    db
      .select()
      .from(playlists)
      .where(and(eq(playlists.id, id), eq(playlists.userId, userId)))
      .limit(1)
  );

export async function tracksOn(playlistId: number, viewerId: number | undefined): Promise<PlaylistTrack[]> {
  const page = await db
    .select({
      entryId: playlistTracks.id,
      id: tracks.id,
      title: tracks.title,
      duration: tracks.duration,
      artist: artists.name,
      album: albums.title,
      image: trackImage(),
    })
    .from(playlistTracks)
    .innerJoin(tracks, eq(tracks.id, playlistTracks.trackId))
    .innerJoin(artists, eq(artists.id, tracks.artistId))
    .leftJoin(albums, eq(albums.id, tracks.albumId))
    .where(eq(playlistTracks.playlistId, playlistId))
    .orderBy(asc(playlistTracks.position), asc(playlistTracks.id))
    .limit(PLAYLIST_MAX);
  return withLoved(page, viewerId, "id");
}

export async function createPlaylist(userId: number, title: string, description: string): Promise<number> {
  const [row] = await db
    .insert(playlists)
    .values({ userId, title, description, createdAt: now() })
    .returning({ id: playlists.id });
  if (!row) throw new Error("Playlist was not saved");
  return row.id;
}

export async function createFilledPlaylist(
  userId: number,
  title: string,
  description: string,
  trackIds: number[]
): Promise<number> {
  return transact(async (tx) => {
    const at = now();
    const [row] = await tx
      .insert(playlists)
      .values({ userId, title, description, createdAt: at })
      .returning({ id: playlists.id });
    if (!row) throw new Error("Playlist was not saved");
    await tx
      .insert(playlistTracks)
      .values(trackIds.map((trackId, i) => ({ playlistId: row.id, trackId, position: i + 1, addedAt: at })));
    return row.id;
  });
}

export async function updatePlaylist(id: number, fields: { title?: string; description?: string }): Promise<void> {
  await db.update(playlists).set(fields).where(eq(playlists.id, id));
}

export async function deletePlaylist(id: number): Promise<void> {
  await db.delete(playlists).where(eq(playlists.id, id));
}

export async function appendTrack(playlistId: number, resolveTrackId: (tx: Tx) => Promise<number>): Promise<void> {
  await transact(async (tx) => {
    // one add at a time per playlist, so the cap and positions hold
    const [playlist] = await tx
      .select({ id: playlists.id })
      .from(playlists)
      .where(eq(playlists.id, playlistId))
      .for("update");
    if (!playlist) missing("playlistNotFound");
    const [last] = await tx
      .select({ p: sql<number>`COALESCE(MAX(${playlistTracks.position}), 0)`, n: count() })
      .from(playlistTracks)
      .where(eq(playlistTracks.playlistId, playlistId));
    if ((last?.n ?? 0) >= PLAYLIST_MAX) fail(400, "playlistFull", { max: PLAYLIST_MAX });
    const trackId = await resolveTrackId(tx);
    await tx.insert(playlistTracks).values({ playlistId, trackId, position: (last?.p ?? 0) + 1, addedAt: now() });
  });
}

/** Puts an entry at `to` (1-based, clamped) and renumbers the rest in their order. */
export async function moveEntry(playlistId: number, entryId: number, to: number): Promise<boolean> {
  return transact(async (tx) => {
    await tx.select({ id: playlists.id }).from(playlists).where(eq(playlists.id, playlistId)).for("update");
    const rows = await tx
      .select({ id: playlistTracks.id })
      .from(playlistTracks)
      .where(eq(playlistTracks.playlistId, playlistId))
      .orderBy(playlistTracks.position, playlistTracks.id);
    const order = rows.map((r) => r.id);
    const from = order.indexOf(entryId);
    if (from < 0) return false;
    order.splice(from, 1);
    order.splice(Math.max(0, Math.min(order.length, to - 1)), 0, entryId);
    await tx.execute(sql`
      UPDATE ${playlistTracks} SET position = o.pos
      FROM unnest(${sql.param(order)}::int[]) WITH ORDINALITY AS o(id, pos)
      WHERE ${playlistTracks.id} = o.id AND ${playlistTracks.playlistId} = ${playlistId}`);
    return true;
  });
}

export async function removeEntry(playlistId: number, entryId: number): Promise<void> {
  await db.delete(playlistTracks).where(and(eq(playlistTracks.id, entryId), eq(playlistTracks.playlistId, playlistId)));
}
