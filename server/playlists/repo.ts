import { withLoved } from "../listening/loved";
import { and, asc, count, desc, eq, getTableColumns, inArray, ne, sql } from "drizzle-orm";
import { trackImage } from "../catalog/art";
import { db, transact, type Tx } from "../db/client";
import { matches } from "../db/dialect";
import { albums, artists, playlists, playlistTracks, tracks, users } from "../db/schema";
import { first, like, now } from "../util";
import type { PlaylistCard, PlaylistTrack } from "../../shared/playlists";
import { PLAYLIST_MAX } from "../../shared/playlist-csv";
import { fail, missing } from "../http";

const POSITION_STEP = 65_536;
const POSITION_MIN = -2_000_000_000;
const POSITION_MAX = 2_000_000_000;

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
  // A deep page has no rows to carry the window count, so the count runs alongside the page instead of after it.
  const [rows, fallback] = await Promise.all([
    db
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
      .offset(offset),
    offset ? playlistCount(userId, search) : 0,
  ]);
  const total = rows[0]?.total ?? fallback;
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

export function findPlaylist(id: number, tx?: Tx): Promise<PlaylistWithOwner | null> {
  const query = (tx ?? db)
    .select({ ...getTableColumns(playlists), owner: users.username, banned: users.banned })
    .from(playlists)
    .innerJoin(users, eq(users.id, playlists.userId))
    .where(eq(playlists.id, id))
    .limit(1);
  return first(tx ? query.for("share") : query);
}

export const findOwnPlaylist = (id: number, userId: number): Promise<Playlist | null> =>
  first(
    db
      .select()
      .from(playlists)
      .where(and(eq(playlists.id, id), eq(playlists.userId, userId)))
      .limit(1)
  );

export async function tracksOn(
  playlistId: number,
  viewerId: number | undefined,
  limit: number,
  offset: number
): Promise<PlaylistTrack[]> {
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
    .limit(limit)
    .offset(offset);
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
    await tx.insert(playlistTracks).values(
      trackIds.map((trackId, i) => ({
        playlistId: row.id,
        trackId,
        position: (i + 1) * POSITION_STEP,
        addedAt: at,
      }))
    );
    return row.id;
  });
}

export async function copyPlaylist(
  sourceId: number,
  userId: number,
  authorize: (source: PlaylistWithOwner) => Promise<void>
): Promise<number> {
  return transact(async (tx) => {
    const source = (await findPlaylist(sourceId, tx)) ?? missing("playlistNotFound");
    await authorize(source);
    const at = now();
    const [row] = await tx
      .insert(playlists)
      .values({ userId, title: source.title, description: source.description, createdAt: at, copiedFromId: source.id })
      .returning({ id: playlists.id });
    if (!row) throw new Error("Playlist was not saved");
    await tx.execute(sql`
      INSERT INTO ${playlistTracks} (playlist_id, track_id, position, added_at)
      SELECT ${row.id}, track_id, (row_number() OVER (ORDER BY position, id) * ${POSITION_STEP})::int, ${at}
      FROM ${playlistTracks}
      WHERE playlist_id = ${source.id}`);
    return row.id;
  });
}

export async function updatePlaylist(id: number, fields: { title?: string; description?: string }): Promise<void> {
  await db.update(playlists).set(fields).where(eq(playlists.id, id));
}

export async function deletePlaylist(id: number): Promise<void> {
  await db.delete(playlists).where(eq(playlists.id, id));
}

async function compactPositions(tx: Tx, playlistId: number, keep?: number): Promise<void> {
  const skip = keep ? sql` AND id <> ${keep}` : sql``;
  await tx.execute(sql`
    UPDATE ${playlistTracks} AS entry SET position = spaced.pos
    FROM (
      SELECT id, (row_number() OVER (ORDER BY position, id) * ${POSITION_STEP})::int AS pos
      FROM ${playlistTracks}
      WHERE playlist_id = ${playlistId}${skip}
    ) AS spaced
    WHERE entry.id = spaced.id`);
}

export async function appendTrack(playlistId: number, resolveTrackId: (tx: Tx) => Promise<number>): Promise<void> {
  await transact(async (tx) => {
    // one add at a time per playlist, so the cap and positions hold
    const [playlist] = await tx
      .select({ id: playlists.id, trackCount: playlists.trackCount })
      .from(playlists)
      .where(eq(playlists.id, playlistId))
      .for("update");
    if (!playlist) missing("playlistNotFound");
    if (playlist.trackCount >= PLAYLIST_MAX) fail(400, "playlistFull", { max: PLAYLIST_MAX });
    const [last] = await tx
      .select({ position: playlistTracks.position })
      .from(playlistTracks)
      .where(eq(playlistTracks.playlistId, playlistId))
      .orderBy(desc(playlistTracks.position))
      .limit(1);
    let position = (last?.position ?? 0) + POSITION_STEP;
    if (position > POSITION_MAX) {
      await compactPositions(tx, playlistId);
      position = (playlist.trackCount + 1) * POSITION_STEP;
    }
    const trackId = await resolveTrackId(tx);
    await tx.insert(playlistTracks).values({ playlistId, trackId, position, addedAt: now() });
  });
}

/** Puts an entry at `to` (1-based, clamped) and leaves room around it for the next move. */
export async function moveEntry(playlistId: number, entryId: number, to: number): Promise<boolean> {
  return transact(async (tx) => {
    const [playlist] = await tx
      .select({ id: playlists.id, trackCount: playlists.trackCount })
      .from(playlists)
      .where(eq(playlists.id, playlistId))
      .for("update");
    if (!playlist) return false;
    const [entry] = await tx
      .select({ id: playlistTracks.id })
      .from(playlistTracks)
      .where(and(eq(playlistTracks.playlistId, playlistId), eq(playlistTracks.id, entryId)))
      .limit(1);
    if (!entry) return false;
    const index = Math.min(playlist.trackCount - 1, Math.max(0, to - 1));
    const neighbour = (offset: number) =>
      tx
        .select({ position: playlistTracks.position })
        .from(playlistTracks)
        .where(and(eq(playlistTracks.playlistId, playlistId), ne(playlistTracks.id, entryId)))
        .orderBy(asc(playlistTracks.position), asc(playlistTracks.id))
        .limit(1)
        .offset(offset);
    const [prev] = index > 0 ? await neighbour(index - 1) : [];
    const [next] = index < playlist.trackCount - 1 ? await neighbour(index) : [];
    const gap = prev && next ? next.position - prev.position : 0;
    let position =
      prev && next
        ? prev.position + Math.floor(gap / 2)
        : prev
          ? prev.position + POSITION_STEP
          : next
            ? next.position - POSITION_STEP
            : POSITION_STEP;
    if ((prev && next && gap <= 1) || position < POSITION_MIN || position > POSITION_MAX) {
      await compactPositions(tx, playlistId, entryId);
      position =
        prev && next
          ? (2 * index + 1) * (POSITION_STEP / 2)
          : prev
            ? playlist.trackCount * POSITION_STEP
            : next
              ? POSITION_STEP / 2
              : POSITION_STEP;
    }
    await tx
      .update(playlistTracks)
      .set({ position })
      .where(and(eq(playlistTracks.id, entryId), eq(playlistTracks.playlistId, playlistId)));
    return true;
  });
}

export async function removeEntry(playlistId: number, entryId: number): Promise<void> {
  await db.delete(playlistTracks).where(and(eq(playlistTracks.id, entryId), eq(playlistTracks.playlistId, playlistId)));
}
