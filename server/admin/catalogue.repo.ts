// A merge moves everything that points at the source over to the target, dropping the source's copy where the
// target already has the same row. The per-listener tallies (user_artists etc.) are kept in step by the triggers
// on `scrobbles`, so they are not touched here.
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  ne,
  notExists,
  notInArray,
  or,
  sql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import { alias, unionAll } from "drizzle-orm/pg-core";
import { db, transact, transactRetry, type Conn, type Tx } from "../db/client";
import {
  albumFolds,
  albums,
  albumTracks,
  artists,
  auditLog,
  catalogueMoves,
  eventArtists,
  lovedTracks,
  nowPlaying,
  obsessions,
  playlistTracks,
  recDislikes,
  recordingMbids,
  scrobbles,
  shouts,
  similarArtists,
  taggings,
  tags,
  trackArtists,
  tracks,
  userAlbums,
  userArtists,
  userTracks,
  wikiLocks,
  wikis,
} from "../db/schema";
import type { AuditEntry } from "../site/audit";
import type {
  AdminTag,
  CatalogueDetails,
  CatalogueItem,
  TracklistTrack,
  CatalogueKind,
  DuplicateArtist,
  OrphanItem,
} from "../../shared/admin-content";
import { auditTx } from "../site/audit";
import { bad, missing } from "../http";
import { like, now } from "../util";
import { getOrCreateTracksTx } from "../catalog/repo";
import { movePairs, moveRefsTx, type ItemMove } from "../catalog/moves";
import { moveEntriesTx, syncAlbumMainsTx, syncMainTx } from "../images/gallery";

export type Kind = CatalogueKind;
export type Actor = { id: number | null; username: string };
type Page = { limit: number; offset: number };
const SCROBBLE_MOVE_BATCH = 2_000;
export type CatRow = { id: number; label: string; artist: string | null; artistId: number | null };

const one = sql`1`;
const matches = (column: AnyColumn, pattern: string) => sql`${column} LIKE ${pattern} ESCAPE '\\'`;
const nothing = sql<null>`NULL`;
const total = async (rows: PromiseLike<{ c: number }[]>) => (await rows)[0]?.c ?? 0;
const tableOf = (kind: Kind) => (kind === "track" ? tracks : kind === "album" ? albums : artists);

async function catRowTx(conn: Conn, kind: Kind, id: number): Promise<CatRow | null> {
  if (kind === "artist") {
    const [a] = await conn.select({ id: artists.id, label: artists.name }).from(artists).where(eq(artists.id, id));
    return a ? { ...a, artist: null, artistId: null } : null;
  }
  if (kind === "album") {
    const [al] = await conn
      .select({ id: albums.id, label: albums.title, artist: artists.name, artistId: albums.artistId })
      .from(albums)
      .innerJoin(artists, eq(artists.id, albums.artistId))
      .where(eq(albums.id, id));
    return al ?? null;
  }
  const [t] = await conn
    .select({ id: tracks.id, label: tracks.title, artist: artists.name, artistId: tracks.artistId })
    .from(tracks)
    .innerJoin(artists, eq(artists.id, tracks.artistId))
    .where(eq(tracks.id, id));
  return t ?? null;
}

export const catRow = (kind: Kind, id: number): Promise<CatRow | null> => catRowTx(db, kind, id);

async function catRowsTx(conn: Conn, kind: Kind, ids: number[]): Promise<Map<number, CatRow>> {
  if (!ids.length) return new Map();
  if (kind === "artist") {
    const rows = await conn
      .select({ id: artists.id, label: artists.name })
      .from(artists)
      .where(inArray(artists.id, ids));
    return new Map(rows.map((r) => [r.id, { ...r, artist: null, artistId: null }]));
  }
  if (kind === "album") {
    const rows = await conn
      .select({ id: albums.id, label: albums.title, artist: artists.name, artistId: albums.artistId })
      .from(albums)
      .innerJoin(artists, eq(artists.id, albums.artistId))
      .where(inArray(albums.id, ids));
    return new Map(rows.map((r) => [r.id, r]));
  }
  const rows = await conn
    .select({ id: tracks.id, label: tracks.title, artist: artists.name, artistId: tracks.artistId })
    .from(tracks)
    .innerJoin(artists, eq(artists.id, tracks.artistId))
    .where(inArray(tracks.id, ids));
  return new Map(rows.map((r) => [r.id, r]));
}
export const catRows = (kind: Kind, ids: number[]): Promise<Map<number, CatRow>> => catRowsTx(db, kind, ids);

export const describe = (r: CatRow) => (r.artist === null ? r.label : `${r.label} by ${r.artist}`);

const tallyOf = (column: AnyColumn) => sql<number>`coalesce(sum(${column}), 0)`.mapWith(Number);

function matchingReleaseIds(table: typeof albums | typeof tracks, pattern: string) {
  return db
    .select({ id: table.id })
    .from(table)
    .where(matches(table.titleNorm, pattern))
    .union(
      db
        .select({ id: table.id })
        .from(artists)
        .innerJoin(table, eq(table.artistId, artists.id))
        .where(matches(artists.nameNorm, pattern))
    );
}

function searchPage(kind: Kind, pattern: string, pg: Page) {
  const table = tableOf(kind);
  const label = kind === "artist" ? artists.nameNorm : kind === "album" ? albums.titleNorm : tracks.titleNorm;
  const matchingIds =
    kind === "artist"
      ? db.select({ id: artists.id }).from(artists).where(matches(artists.nameNorm, pattern))
      : matchingReleaseIds(kind === "album" ? albums : tracks, pattern);
  const matched = db.$with("matching_ids", { id: table.id }).as(matchingIds.getSQL());
  const page = db
    .$with("search_page")
    .as(
      db
        .select({ id: table.id })
        .from(table)
        .innerJoin(matched, eq(matched.id, table.id))
        .orderBy(label, table.id)
        .limit(pg.limit)
        .offset(pg.offset)
    );
  return { matched, page };
}

function searchItems(kind: Kind, page: ReturnType<typeof searchPage>["page"]) {
  const ids = db.select({ id: page.id }).from(page);
  if (kind === "artist") {
    const trackCounts = db
      .select({ artistId: tracks.artistId, n: count().as("artist_track_count") })
      .from(tracks)
      .where(inArray(tracks.artistId, ids))
      .groupBy(tracks.artistId)
      .as("artist_track_counts");
    const albumCounts = db
      .select({ artistId: albums.artistId, n: count().as("artist_album_count") })
      .from(albums)
      .where(inArray(albums.artistId, ids))
      .groupBy(albums.artistId)
      .as("artist_album_counts");
    const plays = db
      .select({ artistId: userArtists.artistId, n: tallyOf(userArtists.plays).as("artist_play_count") })
      .from(userArtists)
      .where(inArray(userArtists.artistId, ids))
      .groupBy(userArtists.artistId)
      .as("artist_plays");
    return db
      .select({
        id: artists.id,
        name: artists.name,
        artist: nothing.as("artist"),
        createdAt: artists.createdAt,
        tracks: sql<number>`coalesce(${trackCounts.n}, 0)`.mapWith(Number).as("tracks"),
        albums: sql<number>`coalesce(${albumCounts.n}, 0)`.mapWith(Number).as("albums"),
        scrobbles: sql<number>`coalesce(${plays.n}, 0)`.mapWith(Number).as("scrobbles"),
        sortLabel: artists.nameNorm,
      })
      .from(artists)
      .innerJoin(page, eq(page.id, artists.id))
      .leftJoin(trackCounts, eq(trackCounts.artistId, artists.id))
      .leftJoin(albumCounts, eq(albumCounts.artistId, artists.id))
      .leftJoin(plays, eq(plays.artistId, artists.id))
      .as("search_items");
  }
  if (kind === "album") {
    const plays = db
      .select({ albumId: userAlbums.albumId, n: tallyOf(userAlbums.plays).as("album_play_count") })
      .from(userAlbums)
      .where(inArray(userAlbums.albumId, ids))
      .groupBy(userAlbums.albumId)
      .as("album_plays");
    const trackCounts = db
      .select({ albumId: tracks.albumId, n: count().as("album_track_count") })
      .from(tracks)
      .where(inArray(tracks.albumId, ids))
      .groupBy(tracks.albumId)
      .as("album_track_counts");
    return db
      .select({
        id: albums.id,
        name: albums.title,
        artist: artists.name,
        createdAt: albums.createdAt,
        tracks: sql<number>`coalesce(${trackCounts.n}, 0)`.mapWith(Number).as("tracks"),
        albums: nothing.as("albums"),
        scrobbles: sql<number>`coalesce(${plays.n}, 0)`.mapWith(Number).as("scrobbles"),
        sortLabel: albums.titleNorm,
      })
      .from(albums)
      .innerJoin(artists, eq(artists.id, albums.artistId))
      .innerJoin(page, eq(page.id, albums.id))
      .leftJoin(plays, eq(plays.albumId, albums.id))
      .leftJoin(trackCounts, eq(trackCounts.albumId, albums.id))
      .as("search_items");
  }
  const plays = db
    .select({ trackId: userTracks.trackId, n: tallyOf(userTracks.plays).as("track_play_count") })
    .from(userTracks)
    .where(inArray(userTracks.trackId, ids))
    .groupBy(userTracks.trackId)
    .as("track_plays");
  return db
    .select({
      id: tracks.id,
      name: tracks.title,
      artist: artists.name,
      createdAt: tracks.createdAt,
      tracks: nothing.as("tracks"),
      albums: nothing.as("albums"),
      scrobbles: sql<number>`coalesce(${plays.n}, 0)`.mapWith(Number).as("scrobbles"),
      sortLabel: tracks.titleNorm,
    })
    .from(tracks)
    .innerJoin(artists, eq(artists.id, tracks.artistId))
    .innerJoin(page, eq(page.id, tracks.id))
    .leftJoin(plays, eq(plays.trackId, tracks.id))
    .as("search_items");
}

export async function search(
  kind: Kind,
  pattern: string,
  pg: Page
): Promise<{ items: CatalogueItem[]; total: number }> {
  const { matched, page } = searchPage(kind, pattern, pg);
  // Start from the count so an out-of-range page still returns the total.
  const totals = db
    .select({ n: count().as("total") })
    .from(matched)
    .as("search_total");
  const results = searchItems(kind, page);
  const { sortLabel, ...item } = results._.selectedFields;
  const rows = await db
    .with(matched, page)
    .select({ item, total: totals.n })
    .from(totals)
    .leftJoin(results, sql`true`)
    .orderBy(sortLabel, results.id);
  return { items: rows.flatMap(({ item }) => (item ? [item] : [])), total: rows[0]?.total ?? 0 };
}

export const artistNames = (after: number, limit: number) =>
  db
    .select({ id: artists.id, name: artists.name })
    .from(artists)
    .where(gt(artists.id, after))
    .orderBy(asc(artists.id))
    .limit(limit);

export async function searchDuplicateArtists(term: string, limit: number): Promise<DuplicateArtist[]> {
  const exact = eq(artists.nameNorm, term);
  const pattern = like(term);
  // A short contains pattern has no usable trigrams; a word prefix can use the index.
  const filter = /[\p{L}\p{N}]{3}/u.test(term)
    ? matches(artists.nameNorm, pattern)
    : /^[\p{L}\p{N}]/u.test(term)
      ? matches(artists.nameNorm, pattern.slice(1))
      : exact;
  const rows = await db
    .select({ id: artists.id })
    .from(artists)
    .where(filter)
    .orderBy(desc(exact), artists.nameNorm)
    .limit(limit);
  if (!rows.length) return [];
  const counts = new Map((await artistsWithCounts(rows.map((row) => row.id))).map((artist) => [artist.id, artist]));
  return rows.flatMap(({ id }) => counts.get(id) ?? []);
}

export function artistsWithCounts(ids: number[]): Promise<DuplicateArtist[]> {
  const trackCounts = db
    .select({ artistId: tracks.artistId, n: count().as("artist_track_count") })
    .from(tracks)
    .where(inArray(tracks.artistId, ids))
    .groupBy(tracks.artistId)
    .as("artist_track_counts");
  const albumCounts = db
    .select({ artistId: albums.artistId, n: count().as("artist_album_count") })
    .from(albums)
    .where(inArray(albums.artistId, ids))
    .groupBy(albums.artistId)
    .as("artist_album_counts");
  const plays = db
    .select({ artistId: userArtists.artistId, n: tallyOf(userArtists.plays).as("artist_play_count") })
    .from(userArtists)
    .where(inArray(userArtists.artistId, ids))
    .groupBy(userArtists.artistId)
    .as("artist_plays");
  return db
    .select({
      id: artists.id,
      name: artists.name,
      scrobbles: sql<number>`coalesce(${plays.n}, 0)`.mapWith(Number),
      tracks: sql<number>`coalesce(${trackCounts.n}, 0)`.mapWith(Number),
      albums: sql<number>`coalesce(${albumCounts.n}, 0)`.mapWith(Number),
    })
    .from(artists)
    .where(inArray(artists.id, ids))
    .leftJoin(trackCounts, eq(trackCounts.artistId, artists.id))
    .leftJoin(albumCounts, eq(albumCounts.artistId, artists.id))
    .leftJoin(plays, eq(plays.artistId, artists.id));
}

async function moveItemRefsTx(tx: Tx, type: Kind, pairs: SQL): Promise<void> {
  const item = sql`ref.item_type = ${type}`;
  await tx.execute(sql`
    INSERT INTO ${taggings} (user_id, tag_id, item_type, item_id, created_at, weight)
    SELECT t.user_id, t.tag_id, t.item_type, move.target, t.created_at, t.weight
    FROM ${pairs} JOIN ${taggings} t ON t.item_type = ${type} AND t.item_id = move.source
    ON CONFLICT DO NOTHING
  `);
  await tx.execute(sql`
    DELETE FROM ${taggings} t USING ${pairs} WHERE t.item_type = ${type} AND t.item_id = move.source
  `);

  // Stage shifted destination versions below zero to avoid collisions with their old keys.
  await tx.execute(sql`
    UPDATE ${wikis} d SET version = -d.version - history.latest
    FROM ${pairs}
    JOIN LATERAL (
      SELECT MAX(s.version) AS latest FROM ${wikis} s WHERE s.item_type = ${type} AND s.item_id = move.source
    ) history ON history.latest > 0
    WHERE d.item_type = ${type} AND d.item_id = move.target
  `);
  await tx.execute(sql`
    UPDATE ${wikis} d SET version = -d.version
    FROM ${pairs} WHERE d.item_type = ${type} AND d.item_id = move.target AND d.version < 0
  `);
  await moveRefsTx(tx, pairs, wikis.itemId, item);
  await moveRefsTx(tx, pairs, shouts.targetId, sql`ref.target_type = ${type}`);
  await moveRefsTx(tx, pairs, wikiLocks.itemId, item, [wikiLocks.itemType]);
}

// Earlier moves into the source follow it, so every old id points straight at a live row.
async function recordMovesTx(tx: Tx, kind: Kind, pairs: SQL): Promise<void> {
  await moveRefsTx(tx, pairs, catalogueMoves.toId, sql`ref.kind = ${kind}`);
  await tx.execute(sql`
    INSERT INTO ${catalogueMoves} (kind, from_id, to_id, moved_at)
    SELECT ${kind}, move.source, move.target, ${now()} FROM ${pairs}
  `);
}

export async function artistMove(source: number) {
  const [move] = await db
    .select({ target: catalogueMoves.toId })
    .from(catalogueMoves)
    .where(and(eq(catalogueMoves.kind, "artist"), eq(catalogueMoves.fromId, source)));
  return move?.target ?? null;
}

export async function artistMergeState(ids: number[]) {
  const [entries, moves] = await Promise.all([
    db.select({ id: artists.id, name: artists.name }).from(artists).where(inArray(artists.id, ids)),
    db
      .select({ source: catalogueMoves.fromId, target: catalogueMoves.toId })
      .from(catalogueMoves)
      .where(and(eq(catalogueMoves.kind, "artist"), inArray(catalogueMoves.fromId, ids))),
  ]);
  return { entries, moves };
}

const atLeast = (column: AnyColumn, n: number) => sql`CASE WHEN ${column} < ${n} THEN ${n} ELSE ${column} END`;

async function mergeTracksTx(tx: Tx, moves: ItemMove[]) {
  if (!moves.length) return;
  const pairs = movePairs(moves);
  await tx.execute(sql`
    INSERT INTO ${trackArtists} (track_id, artist_id, position)
    SELECT move.target, credit.artist_id, credit.position FROM ${pairs}
    JOIN ${tracks} d ON d.id = move.target
    JOIN ${trackArtists} credit ON credit.track_id = move.source AND credit.artist_id <> d.artist_id
    ON CONFLICT DO NOTHING
  `);

  await tx.execute(sql`
    MERGE INTO ${scrobbles} AS play
    USING (
      SELECT move.source, move.target, d.artist_id
      FROM ${pairs} JOIN ${tracks} d ON d.id = move.target
    ) AS move ON play.track_id = move.source
    WHEN MATCHED AND EXISTS (
      SELECT 1 FROM ${scrobbles} AS saved
      WHERE saved.track_id = move.target AND saved.user_id = play.user_id AND saved.played_at = play.played_at
    ) THEN DELETE
    WHEN MATCHED THEN UPDATE SET track_id = move.target, artist_id = move.artist_id
  `);

  await moveRefsTx(tx, pairs, lovedTracks.trackId, undefined, [lovedTracks.userId]);
  await moveRefsTx(tx, pairs, albumTracks.trackId, undefined, [albumTracks.albumId]);
  await tx.execute(sql`
    WITH move AS (SELECT * FROM ${pairs}),
    moved_playlists AS (
      UPDATE ${playlistTracks} ref SET track_id = move.target FROM move WHERE ref.track_id = move.source
    ),
    moved_recordings AS (
      UPDATE ${recordingMbids} ref SET track_id = move.target FROM move WHERE ref.track_id = move.source
    ),
    moved_obsessions AS (
      UPDATE ${obsessions} ref SET track_id = move.target FROM move WHERE ref.track_id = move.source
    )
    UPDATE ${nowPlaying} ref SET track_id = move.target FROM move WHERE ref.track_id = move.source
  `);
  await moveItemRefsTx(tx, "track", pairs);
  await tx.execute(sql`
    UPDATE ${tracks} d SET
      base_playcount = d.base_playcount + s.base_playcount,
      base_listeners = GREATEST(d.base_listeners, s.base_listeners),
      duration = CASE WHEN d.duration = 0 THEN s.duration ELSE d.duration END,
      album_id = COALESCE(d.album_id, s.album_id)
    FROM ${pairs} JOIN ${tracks} s ON s.id = move.source WHERE d.id = move.target
  `);
  await recordMovesTx(tx, "track", pairs);
  await tx.execute(sql`DELETE FROM ${tracks} s USING ${pairs} WHERE s.id = move.source`);
}

async function mergeAlbumsTx(tx: Tx, moves: ItemMove[]) {
  if (!moves.length) return;
  const pairs = movePairs(moves);
  await moveEntriesTx(tx, "album", pairs);
  await moveRefsTx(tx, pairs, albumTracks.albumId, undefined, [albumTracks.trackId]);
  for (const column of [tracks.albumId, scrobbles.albumId, nowPlaying.albumId, albumFolds.albumId]) {
    await moveRefsTx(tx, pairs, column);
  }
  await moveItemRefsTx(tx, "album", pairs);
  await tx.execute(sql`
    INSERT INTO ${albumFolds} (artist_id, title_norm, album_id)
    SELECT s.artist_id, s.title_norm, move.target FROM ${pairs} JOIN ${albums} s ON s.id = move.source
    ON CONFLICT (artist_id, title_norm) DO UPDATE SET album_id = EXCLUDED.album_id
  `);
  await tx.execute(sql`
    UPDATE ${albums} d SET
      base_playcount = d.base_playcount + s.base_playcount,
      base_listeners = GREATEST(d.base_listeners, s.base_listeners),
      image_id = COALESCE(d.image_id, s.image_id),
      release_date = COALESCE(d.release_date, s.release_date)
    FROM ${pairs} JOIN ${albums} s ON s.id = move.source WHERE d.id = move.target
  `);
  await syncAlbumMainsTx(tx, pairs);
  await recordMovesTx(tx, "album", pairs);
  await tx.execute(sql`DELETE FROM ${albums} s USING ${pairs} WHERE s.id = move.source`);
}

function lockArtistMergeChildren(tx: Tx, table: typeof albums | typeof tracks, src: number, dst: number) {
  const sourceTitles = tx.select({ title: table.titleNorm }).from(table).where(eq(table.artistId, src));
  return tx
    .select({ id: table.id })
    .from(table)
    .where(or(eq(table.artistId, src), and(eq(table.artistId, dst), inArray(table.titleNorm, sourceTitles))))
    .orderBy(table.id)
    .for("update");
}

// Albums and tracks the target already has under the same title are merged; the rest move over as they are.
export async function mergeArtistTx(tx: Tx, src: number, dst: number): Promise<{ merged: number; moved: number }> {
  const rows = await tx
    .select()
    .from(artists)
    .where(inArray(artists.id, [src, dst]))
    .orderBy(artists.id)
    .for("update");
  const s = rows.find((row) => row.id === src);
  let merged = 0;
  let moved = 0;
  if (!s) return { merged, moved };
  if (rows.length !== 2) missing("artistNotFound");

  await lockArtistMergeChildren(tx, albums, src, dst);
  await lockArtistMergeChildren(tx, tracks, src, dst);

  const dstTracks = alias(tracks, "dst_tracks");
  const srcTracks = await tx
    .select({ id: tracks.id, twin: dstTracks.id })
    .from(tracks)
    .leftJoin(dstTracks, and(eq(dstTracks.artistId, dst), eq(dstTracks.titleNorm, tracks.titleNorm)))
    .where(eq(tracks.artistId, src))
    .orderBy(tracks.id);
  const trackMoves = srcTracks.flatMap(({ id, twin }) => (twin === null ? [] : [{ source: id, target: twin }]));
  await mergeTracksTx(tx, trackMoves);
  merged += trackMoves.length;
  const movableTracks = srcTracks.filter((t) => t.twin === null).map((t) => t.id);
  if (movableTracks.length) {
    await tx
      .update(tracks)
      .set({ artistId: dst })
      .where(sql`${tracks.id} = ANY(${sql.param(movableTracks)}::int[])`);
    moved += movableTracks.length;
  }

  const dstAlbums = alias(albums, "dst_albums");
  const srcAlbums = await tx
    .select({ id: albums.id, twin: dstAlbums.id })
    .from(albums)
    .leftJoin(dstAlbums, and(eq(dstAlbums.artistId, dst), eq(dstAlbums.titleNorm, albums.titleNorm)))
    .where(eq(albums.artistId, src))
    .orderBy(albums.id);
  const albumMoves = srcAlbums.flatMap(({ id, twin }) => (twin === null ? [] : [{ source: id, target: twin }]));
  await mergeAlbumsTx(tx, albumMoves);
  merged += albumMoves.length;
  const movableAlbums = srcAlbums.filter((a) => a.twin === null).map((a) => a.id);
  if (movableAlbums.length) {
    await tx
      .update(albums)
      .set({ artistId: dst })
      .where(sql`${albums.id} = ANY(${sql.param(movableAlbums)}::int[])`);
    moved += movableAlbums.length;
  }

  const o = alias(similarArtists, "o");
  const ea = alias(eventArtists, "ea");
  const dupSimilarFrom = tx
    .select({ one })
    .from(o)
    .where(and(eq(o.artistId, dst), eq(o.similarId, similarArtists.similarId)));
  const dupSimilarTo = tx
    .select({ one })
    .from(o)
    .where(and(eq(o.artistId, similarArtists.artistId), eq(o.similarId, dst)));
  await tx
    .update(similarArtists)
    .set({ artistId: dst })
    .where(and(eq(similarArtists.artistId, src), notExists(dupSimilarFrom)));
  await tx
    .update(similarArtists)
    .set({ similarId: dst })
    .where(and(eq(similarArtists.similarId, src), notExists(dupSimilarTo)));
  await tx
    .delete(similarArtists)
    .where(
      or(
        eq(similarArtists.artistId, src),
        eq(similarArtists.similarId, src),
        and(eq(similarArtists.artistId, dst), eq(similarArtists.similarId, dst))
      )
    );

  const dupEvent = tx
    .select({ one })
    .from(ea)
    .where(and(eq(ea.eventId, eventArtists.eventId), eq(ea.artistId, dst)));
  await tx
    .update(eventArtists)
    .set({ artistId: dst })
    .where(and(eq(eventArtists.artistId, src), notExists(dupEvent)));
  await tx.delete(eventArtists).where(eq(eventArtists.artistId, src));

  const pairs = movePairs([{ source: src, target: dst }]);
  await moveItemRefsTx(tx, "artist", pairs);
  await moveEntriesTx(tx, "artist", pairs);
  await tx
    .update(artists)
    .set({
      basePlaycount: sql`${artists.basePlaycount} + ${s.basePlaycount}`,
      baseListeners: atLeast(artists.baseListeners, s.baseListeners),
      imageId: sql`COALESCE(${artists.imageId}, ${s.imageId})`,
    })
    .where(eq(artists.id, dst));
  await syncMainTx(tx, "artist", dst);
  await recordMovesTx(tx, "artist", pairs);

  const ta = alias(trackArtists, "ta");
  const dupCredit = tx
    .select({ one })
    .from(ta)
    .where(and(eq(ta.trackId, trackArtists.trackId), eq(ta.artistId, dst)));
  const leads = tx
    .select({ one })
    .from(tracks)
    .where(and(eq(tracks.id, trackArtists.trackId), eq(tracks.artistId, dst)));
  await tx
    .update(trackArtists)
    .set({ artistId: dst })
    .where(and(eq(trackArtists.artistId, src), notExists(dupCredit), notExists(leads)));
  await tx.delete(trackArtists).where(eq(trackArtists.artistId, src));

  return { merged, moved };
}

// History can be millions of rows: move it in short transactions so the merge never holds those locks.
async function drainArtistScrobbles(src: number, dst: number): Promise<void> {
  for (;;) {
    const moved = await db.execute<{ id: number }>(sql`
      WITH batch AS (SELECT id FROM ${scrobbles} WHERE artist_id = ${src} LIMIT ${SCROBBLE_MOVE_BATCH})
      UPDATE ${scrobbles} s SET artist_id = ${dst} FROM batch WHERE s.id = batch.id
      RETURNING s.id`);
    if (!moved.length) return;
  }
}

export const tracklist = (albumId: number): Promise<TracklistTrack[]> =>
  db
    .select({ id: tracks.id, name: tracks.title, artist: artists.name })
    .from(albumTracks)
    .innerJoin(tracks, eq(tracks.id, albumTracks.trackId))
    .innerJoin(artists, eq(artists.id, tracks.artistId))
    .where(eq(albumTracks.albumId, albumId))
    .orderBy(asc(albumTracks.position));

export async function details(kind: Kind, id: number): Promise<CatalogueDetails> {
  if (kind === "artist") {
    const [a] = await db
      .select({ mbid: artists.mbid, spotifyId: artists.spotifyId })
      .from(artists)
      .where(eq(artists.id, id));
    return a ?? {};
  }
  if (kind === "album") {
    const fields = { releaseDate: albums.releaseDate, releaseType: albums.releaseType, mbid: albums.mbid };
    const [al] = await db.select(fields).from(albums).where(eq(albums.id, id));
    return al ?? {};
  }
  const [t] = await db.select({ duration: tracks.duration }).from(tracks).where(eq(tracks.id, id));
  return t ?? {};
}

export async function setDetails(
  kind: Kind,
  id: number,
  set: CatalogueDetails,
  actor: Actor,
  entry: AuditEntry
): Promise<void> {
  await transact(async (tx) => {
    if (kind === "artist") await tx.update(artists).set(set).where(eq(artists.id, id));
    else if (kind === "album") await tx.update(albums).set(set).where(eq(albums.id, id));
    else await tx.update(tracks).set(set).where(eq(tracks.id, id));
    await auditTx(tx, actor, entry);
  });
}

export async function auditEntry(id: number) {
  const [e] = await db
    .select({
      id: auditLog.id,
      action: auditLog.action,
      targetType: auditLog.targetType,
      targetId: auditLog.targetId,
      data: auditLog.data,
    })
    .from(auditLog)
    .where(eq(auditLog.id, id));
  return e ? { ...e, data: JSON.parse(e.data) as Record<string, unknown> } : null;
}

export async function existingTracks(ids: number[]): Promise<number> {
  if (!ids.length) return 0;
  return total(db.select({ c: count() }).from(tracks).where(inArray(tracks.id, ids)));
}

export type TracklistEntry = number | string;

// A title is a track by the album's artist, created when it's new. Tracks taken off no longer point at the album;
// the list is locked so scrobbles can't add them back.
export async function setTracklist(
  album: CatRow,
  entries: TracklistEntry[],
  actor: Actor,
  entry: (trackIds: number[]) => AuditEntry
): Promise<void> {
  const albumId = album.id;
  await transact(async (tx) => {
    await tx.select({ id: albums.id }).from(albums).where(eq(albums.id, albumId)).for("update");
    const resolved = await getOrCreateTracksTx(
      tx,
      entries.flatMap((entry) => (typeof entry === "string" ? [{ artistId: album.artistId!, title: entry }] : []))
    );
    let next = 0;
    const trackIds = entries.map((entry) => (typeof entry === "number" ? entry : resolved[next++]!));
    if (new Set(trackIds).size !== trackIds.length) bad("trackListedTwice");
    await tx.delete(albumTracks).where(eq(albumTracks.albumId, albumId));
    if (trackIds.length) {
      await tx.insert(albumTracks).values(trackIds.map((trackId, i) => ({ albumId, trackId, position: i + 1 })));
      await tx
        .update(tracks)
        .set({ albumId })
        .where(and(inArray(tracks.id, trackIds), isNull(tracks.albumId)));
    }
    const removed = trackIds.length ? notInArray(tracks.id, trackIds) : undefined;
    await tx
      .update(tracks)
      .set({ albumId: null })
      .where(and(eq(tracks.albumId, albumId), removed));
    await tx.update(albums).set({ tracklistLocked: true }).where(eq(albums.id, albumId));
    await auditTx(tx, actor, entry(trackIds));
  });
}

type MergeDetail = { merged?: number; moved?: number };

// Also returns the artists whose listeners changed, so their taste matches can be refreshed.
export async function merge(
  kind: Kind,
  src: number,
  dst: number,
  actor: Actor,
  entry: (detail: MergeDetail) => AuditEntry
): Promise<{ detail: MergeDetail; artists: number[] }> {
  const result = await transactRetry(async (tx) => {
    let detail: MergeDetail = {};
    let changed = [dst];
    if (kind === "artist") {
      detail = await mergeArtistTx(tx, src, dst);
    } else if (kind === "album") {
      const rows = await tx
        .select({ id: albums.id })
        .from(albums)
        .where(inArray(albums.id, [src, dst]))
        .orderBy(albums.id)
        .for("update");
      if (rows.length === 2) await mergeAlbumsTx(tx, [{ source: src, target: dst }]);
      changed = [];
    } else {
      const rows = await tx
        .select({ id: tracks.artistId })
        .from(tracks)
        .where(inArray(tracks.id, [src, dst]))
        .orderBy(tracks.id)
        .for("update");
      changed = rows.map((t) => t.id);
      if (rows.length === 2) await mergeTracksTx(tx, [{ source: src, target: dst }]);
    }
    await auditTx(tx, actor, entry(detail));
    return { detail, artists: [...new Set(changed)] };
  });
  if (kind === "artist") {
    await drainArtistScrobbles(src, dst);
    await db.delete(artists).where(eq(artists.id, src));
  }
  return result;
}

// For albums and tracks, a clash is only with the same artist.
export async function nameClash(kind: Kind, row: CatRow, nameNorm: string): Promise<number | null> {
  if (kind === "artist") {
    const [a] = await db
      .select({ id: artists.id })
      .from(artists)
      .where(and(eq(artists.nameNorm, nameNorm), ne(artists.id, row.id)))
      .limit(1);
    return a?.id ?? null;
  }
  const table = kind === "album" ? albums : tracks;
  const [r] = await db
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.artistId, row.artistId ?? 0), eq(table.titleNorm, nameNorm), ne(table.id, row.id)))
    .limit(1);
  return r?.id ?? null;
}

export async function rename(kind: Kind, id: number, name: string, nameNorm: string): Promise<void> {
  if (kind === "artist") {
    await db.update(artists).set({ name, nameNorm }).where(eq(artists.id, id));
    return;
  }
  const table = kind === "album" ? albums : tracks;
  await transact(async (tx) => {
    for (;;) {
      const [row] = await tx.select({ artistId: table.artistId }).from(table).where(eq(table.id, id));
      if (!row) return;
      // Artist merges must see a stable set of matching titles, including titles with no match yet.
      const [owner] = await tx
        .select({ id: artists.id })
        .from(artists)
        .where(eq(artists.id, row.artistId))
        .for("key share");
      if (!owner) continue;
      const [renamed] = await tx
        .update(table)
        .set({ title: name, titleNorm: nameNorm })
        .where(and(eq(table.id, id), eq(table.artistId, owner.id)))
        .returning({ id: table.id });
      if (renamed) return;
    }
  });
}

const orphanReferences = {
  track: [
    lovedTracks.trackId,
    playlistTracks.trackId,
    obsessions.trackId,
    nowPlaying.trackId,
    albumTracks.trackId,
    trackArtists.trackId,
    recordingMbids.trackId,
  ],
  album: [tracks.albumId, albumTracks.albumId, nowPlaying.albumId],
  artist: [
    tracks.artistId,
    albums.artistId,
    eventArtists.artistId,
    trackArtists.artistId,
    albumFolds.artistId,
    recDislikes.artistId,
  ],
};

function orphan(kind: Kind, imported: boolean) {
  const table = tableOf(kind);
  const playRef = kind === "track" ? scrobbles.trackId : kind === "album" ? scrobbles.albumId : scrobbles.artistId;
  const refs = unionAll(
    db.select({ id: taggings.itemId }).from(taggings).where(eq(taggings.itemType, kind)),
    db.select({ id: wikis.itemId }).from(wikis).where(eq(wikis.itemType, kind)),
    db.select({ id: shouts.targetId }).from(shouts).where(eq(shouts.targetType, kind)),
    ...orphanReferences[kind].map((id) => db.select({ id: sql<number>`${id}`.as("id") }).from(id.table))
  ).as("catalogue_refs");

  // Keep the large scrobble table separate so PostgreSQL can use its reference index.
  return and(
    imported ? undefined : and(eq(table.basePlaycount, 0), eq(table.baseListeners, 0)),
    notExists(db.select({ one }).from(scrobbles).where(eq(playRef, table.id))),
    notExists(db.select({ one }).from(refs).where(eq(refs.id, table.id)))
  );
}

export async function orphansPage(
  kind: Kind,
  imported: boolean,
  limit: number
): Promise<{ items: OrphanItem[]; total: number }> {
  const table = tableOf(kind);
  const order = [desc(table.createdAt), desc(table.id)];
  const page = db
    .select({
      id: table.id,
      total: sql<number>`count(*) OVER ()::int`.as("total"),
    })
    .from(table)
    .where(orphan(kind, imported))
    .orderBy(...order)
    .limit(limit)
    .as("orphan_page");
  const release = "artistId" in table;
  const query = db
    .select({
      id: table.id,
      name: release ? table.title : table.name,
      artist: release ? artists.name : nothing,
      createdAt: table.createdAt,
      basePlaycount: table.basePlaycount,
      total: page.total,
    })
    .from(page)
    .innerJoin(table, eq(table.id, page.id))
    .$dynamic();
  const rows = await (release ? query.innerJoin(artists, eq(artists.id, table.artistId)) : query).orderBy(...order);
  return { items: rows.map(({ total: _, ...item }) => item), total: rows[0]?.total ?? 0 };
}

// Rechecks each id, since something may have started using an item since the list was loaded.
export async function deleteOrphans(
  kind: Kind,
  ids: number[],
  actor: Actor,
  entry: (ids: number[], names: string[]) => AuditEntry
): Promise<number> {
  return transact(async (tx) => {
    const table = tableOf(kind);
    // Take the locks before the recheck so its snapshot includes references committed while waiting.
    const locked = await tx
      .select({ id: table.id })
      .from(table)
      .where(inArray(table.id, ids))
      .orderBy(table.id)
      .for("update");
    const candidates = locked.map((r) => r.id);
    if (!candidates.length) return 0;
    const found = await catRowsTx(tx, kind, candidates);
    const deleted = await tx
      .delete(table)
      .where(and(inArray(table.id, candidates), orphan(kind, true)))
      .returning({ id: table.id });
    const still = deleted.map((r) => r.id).sort((a, b) => a - b);
    if (!still.length) return 0;
    const names = still.flatMap((id) => {
      const row = found.get(id);
      return row ? [describe(row)] : [];
    });
    if (kind === "artist") {
      await tx
        .delete(similarArtists)
        .where(or(inArray(similarArtists.artistId, still), inArray(similarArtists.similarId, still)));
    }
    await auditTx(tx, actor, entry(still, names));
    return still.length;
  });
}

const tagWhere = (pattern: string | null) => (pattern === null ? undefined : matches(tags.nameNorm, pattern));

export async function tagRows(pattern: string | null, byName: boolean, pg: Page): Promise<AdminTag[]> {
  const order = byName ? [asc(tags.nameNorm)] : [desc(tags.useCount), asc(tags.nameNorm)];
  const page = await db
    .select({ id: tags.id, name: tags.name, uses: tags.useCount, users: tags.taggers })
    .from(tags)
    .where(tagWhere(pattern))
    .orderBy(...order)
    .limit(pg.limit)
    .offset(pg.offset);
  if (!page.length) return [];
  // The running totals cover uses and taggers; only the imported share still needs the taggings rows.
  const imported = await db
    .select({ tagId: taggings.tagId, n: count().as("n") })
    .from(taggings)
    .where(
      and(
        inArray(
          taggings.tagId,
          page.map((t) => t.id)
        ),
        isNull(taggings.userId)
      )
    )
    .groupBy(taggings.tagId);
  const importedOf = new Map(imported.map((row) => [row.tagId, Number(row.n)]));
  return page.map((t) => ({
    ...t,
    uses: Number(t.uses),
    users: Number(t.users),
    imported: importedOf.get(t.id) ?? 0,
  }));
}

export const tagCount = (pattern: string | null): Promise<number> =>
  total(db.select({ c: count() }).from(tags).where(tagWhere(pattern)));

// Returns how many uses the tag had.
/** Its scrobbles and tracks stay, without an album. */
export async function deleteAlbum(id: number, actor: Actor, entry: (scrobbles: number) => AuditEntry): Promise<void> {
  await transactRetry(async (tx) => {
    await tx.select({ id: albums.id }).from(albums).where(eq(albums.id, id)).for("update");
    // Count inside the update: a popular album can hold millions of plays, and RETURNING would ship every id back.
    const [moved] = await tx.execute<{ n: number }>(
      sql`WITH moved AS (UPDATE ${scrobbles} SET ${scrobbles.albumId} = NULL WHERE ${scrobbles.albumId} = ${id} RETURNING 1)
          SELECT count(*)::int AS n FROM moved`
    );
    await tx.update(nowPlaying).set({ albumId: null }).where(eq(nowPlaying.albumId, id));
    await tx.delete(albums).where(eq(albums.id, id));
    await auditTx(tx, actor, entry(moved?.n ?? 0));
  });
}

export async function deleteTag(id: number, actor: Actor, entry: (uses: number) => AuditEntry): Promise<number> {
  return transact(async (tx) => {
    const uses = await total(tx.select({ c: count() }).from(taggings).where(eq(taggings.tagId, id)));
    await tx.delete(taggings).where(eq(taggings.tagId, id));
    await tx.delete(wikis).where(and(eq(wikis.itemType, "tag"), eq(wikis.itemId, id)));
    await tx.delete(shouts).where(and(eq(shouts.targetType, "tag"), eq(shouts.targetId, id)));
    await tx.delete(wikiLocks).where(and(eq(wikiLocks.itemType, "tag"), eq(wikiLocks.itemId, id)));
    await tx.delete(tags).where(eq(tags.id, id));
    await auditTx(tx, actor, entry(uses));
    return uses;
  });
}
