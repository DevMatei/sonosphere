import { lovedBy } from "../listening/loved";
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  getTableColumns,
  gt,
  inArray,
  isNotNull,
  isNull,
  like,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { db, transact, type Tx } from "../db/client";
import { pairsIn } from "../db/dialect";
import {
  albumFolds,
  albums,
  albumTracks,
  artistMbidConflicts,
  artists,
  eventArtists,
  eventAttendance,
  events,
  journals,
  lovedTracks,
  recordingMbids,
  tags,
  tracks,
  trackArtists,
  userAlbums,
  userArtists,
  userTracks,
  users,
} from "../db/schema";
import { eventLineups } from "../events/lineup";
import { artistComment, creditsAny, mbdbOn } from "../metadata/mbdb";
import { artistIdByMbid, updateArtistMbid } from "./artist-mbid";
import { openListener, publicCols } from "../users/repo";
import { withCosmetics } from "../users/appearance";
import { clean, first, norm, now } from "../util";
import type {
  ArtistAlbum,
  ArtistAlbumWithPlays,
  EventSummary,
  ItemType,
  LatestAlbum,
  Listener,
  OtherAlbum,
  TrackAlbum,
} from "../../shared/catalog";

export type Artist = typeof artists.$inferSelect;
type Album = typeof albums.$inferSelect;
type Track = typeof tracks.$inferSelect;
export type Tag = typeof tags.$inferSelect;
export type AlbumWithArtist = Album & { artist: string; artistImage: Artist["imageId"] };
export type TrackWithArtist = Track & {
  artist: string;
  artistImage: Artist["imageId"];
  albumTitle: Album["title"] | null;
  albumImage: Album["imageId"];
};
export type ItemRows = {
  artist: Artist;
  album: Album;
  track: Track;
  tag: Tag;
  user: typeof users.$inferSelect;
  event: typeof events.$inferSelect;
  journal: typeof journals.$inferSelect;
};

export async function findArtist(name: string, correctedName = name): Promise<Artist | null> {
  const exact = norm(name);
  const corrected = norm(correctedName);
  if (exact === corrected) return first(db.select().from(artists).where(eq(artists.nameNorm, exact)).limit(1));
  const [found, fallback] = await Promise.all([
    first(db.select().from(artists).where(eq(artists.nameNorm, exact)).limit(1)),
    first(db.select().from(artists).where(eq(artists.nameNorm, corrected)).limit(1)),
  ]);
  return found ?? fallback;
}

export type ArtistName = Pick<Artist, "id" | "name" | "nameNorm" | "imageId">;

export async function findArtists(names: string[]): Promise<Map<string, ArtistName>> {
  const wanted = [...new Set(names.map(norm))];
  if (!wanted.length) return new Map();
  const rows = await db
    .select({ id: artists.id, name: artists.name, nameNorm: artists.nameNorm, imageId: artists.imageId })
    .from(artists)
    .where(inArray(artists.nameNorm, wanted));
  return new Map(rows.map((artist) => [artist.nameNorm, artist]));
}

export const findAlbum = (artist: string, title: string): Promise<AlbumWithArtist | null> =>
  first(
    db
      .select({ ...getTableColumns(albums), artist: artists.name, artistImage: artists.imageId })
      .from(albums)
      .innerJoin(artists, eq(artists.id, albums.artistId))
      .where(and(eq(artists.nameNorm, norm(artist)), eq(albums.titleNorm, norm(title))))
      .limit(1)
  );

export const findTrack = (artist: string, title: string): Promise<TrackWithArtist | null> =>
  first(
    db
      .select({
        ...getTableColumns(tracks),
        artist: artists.name,
        artistImage: artists.imageId,
        albumTitle: albums.title,
        albumImage: albums.imageId,
      })
      .from(tracks)
      .innerJoin(artists, eq(artists.id, tracks.artistId))
      .leftJoin(albums, eq(albums.id, tracks.albumId))
      .where(and(eq(artists.nameNorm, norm(artist)), eq(tracks.titleNorm, norm(title))))
      .limit(1)
  );

export async function findTracks(pairs: { artist: string; title: string }[]): Promise<Map<string, TrackWithArtist>> {
  if (!pairs.length) return new Map();
  const wanted = new Map<string, [string, string]>();
  for (const pair of pairs) {
    const normed: [string, string] = [norm(pair.artist), norm(pair.title)];
    const key = JSON.stringify(normed);
    if (!wanted.has(key)) wanted.set(key, normed);
  }
  const rows = await db
    .select({
      ...getTableColumns(tracks),
      artist: artists.name,
      artistImage: artists.imageId,
      albumTitle: albums.title,
      albumImage: albums.imageId,
    })
    .from(tracks)
    .innerJoin(artists, eq(artists.id, tracks.artistId))
    .leftJoin(albums, eq(albums.id, tracks.albumId))
    // The pairs themselves, not their artist and title sets: those would multiply into every combination.
    .where(pairsIn(artists.nameNorm, tracks.titleNorm, [...wanted.values()]));
  const found = new Map<string, TrackWithArtist>();
  for (const row of rows) {
    const key = JSON.stringify([norm(row.artist), norm(row.title)]);
    if (!found.has(key)) found.set(key, row);
  }
  return found;
}

export const findTag = (name: string): Promise<Tag | null> =>
  first(
    db
      .select()
      .from(tags)
      .where(eq(tags.nameNorm, norm(name)))
      .limit(1)
  );

const byId: { [K in ItemType]: (id: number) => Promise<ItemRows[K] | null> } = {
  artist: (id) => first(db.select().from(artists).where(eq(artists.id, id)).limit(1)),
  album: (id) => first(db.select().from(albums).where(eq(albums.id, id)).limit(1)),
  track: (id) => first(db.select().from(tracks).where(eq(tracks.id, id)).limit(1)),
  tag: (id) => first(db.select().from(tags).where(eq(tags.id, id)).limit(1)),
  user: (id) => first(db.select().from(users).where(eq(users.id, id)).limit(1)),
  event: (id) => first(db.select().from(events).where(eq(events.id, id)).limit(1)),
  journal: (id) => first(db.select().from(journals).where(eq(journals.id, id)).limit(1)),
};
export const ITEM_TYPES = Object.keys(byId) as ItemType[];
export const findItem = <K extends ItemType>(type: K, id: number): Promise<ItemRows[K] | null> => byId[type](id);

export async function albumReleaseDates(ids: number[]): Promise<Map<number, string>> {
  if (!ids.length) return new Map();
  const rows = await db
    .select({ id: albums.id, releaseDate: albums.releaseDate })
    .from(albums)
    .where(inArray(albums.id, ids));
  const out = new Map<number, string>();
  for (const row of rows) if (row.releaseDate) out.set(row.id, row.releaseDate);
  return out;
}

const labelled = (name: string, disambig: string) => `${name} (${disambig})`;
/** Whether a recording listened to as the artist's is credited to that id, or null when that can't be told. */
async function heard(artistId: number, mbid: string): Promise<boolean | null> {
  const [conflict] = await db
    .select({ mbid: artistMbidConflicts.mbid })
    .from(artistMbidConflicts)
    .where(eq(artistMbidConflicts.artistId, artistId))
    .limit(1);
  if (conflict?.mbid === mbid) return false;

  const batchSize = 2000;
  let after: string | undefined;
  // The catalog and MusicBrainz use separate database connections.
  while (true) {
    const recordings: { mbid: string }[] = await db
      .select({ mbid: recordingMbids.mbid })
      .from(recordingMbids)
      .innerJoin(tracks, eq(tracks.id, recordingMbids.trackId))
      .where(and(eq(tracks.artistId, artistId), after === undefined ? undefined : gt(recordingMbids.mbid, after)))
      .orderBy(asc(recordingMbids.mbid))
      .limit(batchSize);
    if (!recordings.length) break;

    const confirmed = await creditsAny(
      recordings.map((r) => r.mbid),
      mbid
    ).catch(() => null);
    if (confirmed !== false) return confirmed;
    if (recordings.length < batchSize) break;
    after = recordings[recordings.length - 1]!.mbid;
  }
  await db
    .insert(artistMbidConflicts)
    .values({ artistId, mbid })
    .onConflictDoUpdate({ target: artistMbidConflicts.artistId, set: { mbid } });
  return false;
}

class ArtistEvidenceNeeded extends Error {
  constructor(
    readonly artistId: number,
    readonly currentMbid: string,
    readonly incomingMbid: string
  ) {
    super("MusicBrainz evidence needed for artist name collision");
  }
}

type ArtistEvidence = { credits: Map<string, boolean | null>; comments: Map<string, string> };
const creditKey = (id: number, mbid: string) => `${id}:${mbid}`;

export async function withArtistEvidence<T>(run: (evidence: ArtistEvidence) => Promise<T>): Promise<T> {
  const evidence: ArtistEvidence = { credits: new Map(), comments: new Map() };
  for (;;) {
    try {
      return await run(evidence);
    } catch (error) {
      if (!(error instanceof ArtistEvidenceNeeded)) throw error;
      // The caller's write transaction has rolled back before either MusicBrainz query runs.
      const { artistId, currentMbid, incomingMbid } = error;
      const key = creditKey(artistId, currentMbid);
      if (!evidence.credits.has(key)) evidence.credits.set(key, await heard(artistId, currentMbid));
      if (evidence.credits.get(key) && !evidence.comments.has(incomingMbid)) {
        evidence.comments.set(incomingMbid, await artistComment(incomingMbid).catch(() => ""));
      }
    }
  }
}

const escapeLike = (value: string) => value.replace(/[\\%_]/g, "\\$&");

/** Suffixes already used for `name (suffix)`, read in one lookup instead of probing one name at a time. */
async function usedDisambiguations(tx: Tx, name: string): Promise<Set<string>> {
  const prefix = `${norm(name)} (`;
  const rows = await tx
    .select({ nameNorm: artists.nameNorm })
    .from(artists)
    .where(like(artists.nameNorm, `${escapeLike(prefix)}%`));
  return new Set(rows.map((row) => row.nameNorm.slice(prefix.length, -1)));
}

/**
 * A known MusicBrainz id identifies the artist across spellings. For a new id that collides with a confirmed
 * artist of the same name, use MusicBrainz's comment in brackets ("ACE (Japanese heavy metal band)").
 */
export async function getOrCreateArtistTx(
  tx: Tx,
  name: string,
  mbid?: string | null,
  evidence?: ArtistEvidence
): Promise<number> {
  const n = norm(name);
  const [main] = await tx.select({ id: artists.id, mbid: artists.mbid }).from(artists).where(eq(artists.nameNorm, n));
  if (main && (!mbid || main.mbid === mbid)) return main.id;
  if (mbid) {
    const known = await artistIdByMbid(tx, mbid);
    if (known !== undefined) return known;
  }
  let disambig = "";
  if (main && mbid) {
    if (main.mbid && !mbdbOn) return main.id;
    const confirmed = main.mbid ? evidence?.credits.get(creditKey(main.id, main.mbid)) : false;
    if (main.mbid && confirmed === undefined) {
      // An artist created earlier in this transaction has no recording links and no stable ID until commit.
      const [linked] = await tx
        .select({ mbid: recordingMbids.mbid })
        .from(recordingMbids)
        .innerJoin(tracks, eq(tracks.id, recordingMbids.trackId))
        .where(eq(tracks.artistId, main.id))
        .limit(1);
      if (linked) throw new ArtistEvidenceNeeded(main.id, main.mbid, mbid);
    }
    if (confirmed === null) return main.id;
    // an id found by looking the name up can be another artist of it; one sent with a listen is what was heard
    if (!confirmed) {
      const expected = main.mbid === null ? isNull(artists.mbid) : eq(artists.mbid, main.mbid);
      if (await updateArtistMbid(tx, main.id, { mbid, metaAt: null }, expected)) return main.id;
      const [current] = await tx
        .select({ id: artists.id, mbid: artists.mbid })
        .from(artists)
        .where(eq(artists.nameNorm, n));
      if (current?.mbid === mbid) return current.id;
      const heldBy = await artistIdByMbid(tx, mbid);
      if (heldBy !== undefined) return heldBy;
      return current?.id ?? main.id;
    }
    const comment = evidence?.comments.get(mbid);
    if (comment === undefined) throw new ArtistEvidenceNeeded(main.id, main.mbid!, mbid);
    disambig = comment;
  }
  let shown = clean(name);
  if (main) {
    const used = await usedDisambiguations(tx, shown);
    if (!disambig) disambig = "2";
    if (used.has(disambig.toLowerCase())) {
      let i = 2;
      while (used.has(String(i))) i++;
      disambig = String(i);
    }
    shown = labelled(shown, disambig);
  }
  const [created] = await tx
    .insert(artists)
    .values({ name: shown, nameNorm: norm(shown), disambig, mbid: mbid || null, createdAt: now() })
    .onConflictDoNothing()
    .returning({ id: artists.id });
  if (created) return created.id;

  if (mbid) {
    const known = await artistIdByMbid(tx, mbid);
    if (known !== undefined) return known;
  }

  // A concurrent caller created it first; take that row.
  const [existing] = await tx
    .select({ id: artists.id })
    .from(artists)
    .where(eq(artists.nameNorm, norm(shown)));
  if (!existing) throw new Error("Artist disappeared after concurrent creation");
  return existing.id;
}

/** Resolves names without MusicBrainz ids in bulk, creating only the ones that are new. */
export async function getOrCreateArtistIdsTx(tx: Tx, names: string[]): Promise<number[]> {
  if (!names.length) return [];
  const wanted = names.map((raw) => {
    const name = clean(raw);
    return { key: norm(name), name };
  });
  const unique = new Map<string, string>();
  for (const { key, name } of wanted) if (!unique.has(key)) unique.set(key, name);
  const byKey = new Map<string, number>();
  const load = async (keys: string[]) => {
    const rows = await tx
      .select({ id: artists.id, nameNorm: artists.nameNorm })
      .from(artists)
      .where(inArray(artists.nameNorm, keys));
    for (const row of rows) byKey.set(row.nameNorm, row.id);
  };
  await load([...unique.keys()]);

  const missing = [...unique].filter(([key]) => !byKey.has(key));
  if (missing.length) {
    const created = await tx
      .insert(artists)
      .values(missing.map(([nameNorm, name]) => ({ name, nameNorm, createdAt: now() })))
      .onConflictDoNothing()
      .returning({ id: artists.id, nameNorm: artists.nameNorm });
    for (const row of created) byKey.set(row.nameNorm, row.id);

    const raced = missing.filter(([key]) => !byKey.has(key)).map(([key]) => key);
    if (raced.length) await load(raced);
  }
  return wanted.map(({ key }) => byKey.get(key)!);
}

/** The album with this title, or the one an earlier merge folded that title into. */
async function findAlbumTx(tx: Tx, artistId: number, title: string): Promise<number | null> {
  const n = norm(title);
  const [row] = await tx
    .select({ id: albums.id, rank: sql<number>`0`.as("rank") })
    .from(albums)
    .where(and(eq(albums.artistId, artistId), eq(albums.titleNorm, n)))
    .unionAll(
      tx
        .select({ id: sql<number>`${albumFolds.albumId}`.as("id"), rank: sql<number>`1`.as("rank") })
        .from(albumFolds)
        .where(and(eq(albumFolds.artistId, artistId), eq(albumFolds.titleNorm, n)))
    )
    .orderBy(asc(sql`rank`))
    .limit(1);
  return row?.id ?? null;
}

export async function getOrCreateAlbumTx(
  tx: Tx,
  artistId: number,
  title: string,
  releaseDate: string | null = null
): Promise<number> {
  const n = norm(title);
  const found = await findAlbumTx(tx, artistId, title);
  if (found !== null) return found;
  const [created] = await tx
    .insert(albums)
    .values({ artistId, title: clean(title), titleNorm: n, releaseDate, createdAt: now() })
    .onConflictDoNothing({ target: [albums.artistId, albums.titleNorm] })
    .returning({ id: albums.id });
  if (created) return created.id;

  // A concurrent creator may have committed after our lookup; read it in a fresh statement snapshot.
  const raced = await findAlbumTx(tx, artistId, title);
  if (raced !== null) return raced;
  throw new Error("Album disappeared after concurrent creation");
}

const trackSeconds = (duration: number) =>
  Number.isFinite(duration) && duration > 0 && duration <= 86_400 ? Math.round(duration) : 0;

const nextPositions = new WeakMap<Tx, Map<number, number>>();
// Appends in one transaction can continue from a position read once per album.
function positionCache(tx: Tx): Map<number, number> {
  let cache = nextPositions.get(tx);
  if (!cache) {
    cache = new Map();
    nextPositions.set(tx, cache);
  }
  return cache;
}

const albumLocks = new WeakMap<Tx, Map<number, boolean>>();
async function albumLocked(tx: Tx, albumId: number): Promise<boolean> {
  let cache = albumLocks.get(tx);
  if (!cache) {
    cache = new Map();
    albumLocks.set(tx, cache);
  }
  const known = cache.get(albumId);
  if (known !== undefined) return known;
  const [album] = await tx
    .select({ locked: albums.tracklistLocked })
    .from(albums)
    .where(eq(albums.id, albumId))
    .for("no key update");
  const locked = !!album?.locked;
  cache.set(albumId, locked);
  return locked;
}

async function ensureTrackTx(
  tx: Tx,
  artistId: number,
  title: string,
  duration: number,
  albumId: number | null,
  position?: number,
  skipBusyDuration = false
): Promise<{ id: number; albumId: number | null }> {
  const n = norm(title);
  const seconds = trackSeconds(duration);
  const [row] = await tx
    .select({
      id: tracks.id,
      albumId: tracks.albumId,
      duration: tracks.duration,
      listed:
        albumId === null
          ? sql<boolean>`false`
          : sql<boolean>`${exists(
              tx
                .select({ one: sql`1` })
                .from(albumTracks)
                .where(and(eq(albumTracks.albumId, albumId), eq(albumTracks.trackId, tracks.id)))
            )}`,
    })
    .from(tracks)
    .where(and(eq(tracks.artistId, artistId), eq(tracks.titleNorm, n)));
  let id: number;
  let currentAlbumId: number | null;
  let listed = false;
  let needsDuration = false;
  if (row) {
    id = row.id;
    currentAlbumId = row.albumId;
    listed = row.listed;
    needsDuration = seconds > 0 && row.duration === 0;
  } else {
    const [created] = await tx
      .insert(tracks)
      .values({ artistId, title: clean(title), titleNorm: n, duration: seconds, albumId, createdAt: now() })
      .onConflictDoNothing({ target: [tracks.artistId, tracks.titleNorm] })
      .returning({ id: tracks.id });
    if (created) {
      id = created.id;
      currentAlbumId = albumId;
    } else {
      // a concurrent caller created it first; take that row
      const [existing] = await tx
        .select({ id: tracks.id, albumId: tracks.albumId, duration: tracks.duration })
        .from(tracks)
        .where(and(eq(tracks.artistId, artistId), eq(tracks.titleNorm, n)));
      if (!existing) throw new Error("Track disappeared after concurrent creation");
      id = existing.id;
      currentAlbumId = existing.albumId;
      needsDuration = seconds > 0 && existing.duration === 0;
    }
  }
  if (needsDuration) {
    const missingDuration = and(eq(tracks.id, id), eq(tracks.duration, 0));
    const target = skipBusyDuration
      ? inArray(
          tracks.id,
          tx.select({ id: tracks.id }).from(tracks).where(missingDuration).for("no key update", { skipLocked: true })
        )
      : missingDuration;
    await tx.update(tracks).set({ duration: seconds }).where(target);
  }

  if (albumId === null) return { id, albumId: currentAlbumId };
  if (!listed && (await albumLocked(tx, albumId))) return { id, albumId: currentAlbumId };
  if (currentAlbumId === null) {
    await tx
      .update(tracks)
      .set({ albumId })
      .where(and(eq(tracks.id, id), isNull(tracks.albumId)));
    currentAlbumId = albumId;
  }
  if (!listed) {
    let pos = position;
    if (pos === undefined) {
      const positions = positionCache(tx);
      pos = positions.get(albumId);
      if (pos === undefined) {
        const [last] = await tx
          .select({ position: sql<number>`COALESCE(MAX(${albumTracks.position}), 0)` })
          .from(albumTracks)
          .where(eq(albumTracks.albumId, albumId));
        pos = (last?.position ?? 0) + 1;
      }
      positions.set(albumId, pos + 1);
    }
    // another caller may have listed it after our lookup; its position wins
    await tx.insert(albumTracks).values({ albumId, trackId: id, position: pos }).onConflictDoNothing();
  }
  return { id, albumId: currentAlbumId };
}

/**
 * A known track gains the duration or album if it had none. When an album is given the track is added to its
 * track list (at `position`, or at the end), unless an admin has locked that list.
 */
export async function getOrCreateTrackTx(
  tx: Tx,
  artistId: number,
  title: string,
  duration = 0,
  albumId: number | null = null,
  position?: number
): Promise<number> {
  return (await ensureTrackTx(tx, artistId, title, duration, albumId, position)).id;
}

export type TrackInput = { artistId: number; title: string; duration?: number; albumId?: number | null };

async function linkTracksTx(tx: Tx, links: Map<string, { albumId: number; trackId: number }>): Promise<void> {
  if (!links.size) return;
  const all = [...links.values()];
  const albumIds = [...new Set(all.map((link) => link.albumId))];
  const trackIds = [...new Set(all.map((link) => link.trackId))];

  const locked = new Set<number>();
  const albumRows = await tx
    .select({ id: albums.id, tracklistLocked: albums.tracklistLocked })
    .from(albums)
    .where(inArray(albums.id, albumIds));
  for (const row of albumRows) if (row.tracklistLocked) locked.add(row.id);

  const listed = new Set<string>();
  const listingRows = await tx
    .select({ albumId: albumTracks.albumId, trackId: albumTracks.trackId })
    .from(albumTracks)
    .where(and(inArray(albumTracks.albumId, albumIds), inArray(albumTracks.trackId, trackIds)));
  for (const row of listingRows) listed.add(`${row.albumId}:${row.trackId}`);

  const next = positionCache(tx);
  const maxRows = await tx
    .select({ albumId: albumTracks.albumId, position: sql<number>`MAX(${albumTracks.position})` })
    .from(albumTracks)
    .where(inArray(albumTracks.albumId, albumIds))
    .groupBy(albumTracks.albumId);
  for (const row of maxRows) {
    if (!next.has(row.albumId)) next.set(row.albumId, Number(row.position ?? 0) + 1);
  }

  const values: { albumId: number; trackId: number; position: number }[] = [];
  for (const link of all) {
    if (locked.has(link.albumId) || listed.has(`${link.albumId}:${link.trackId}`)) continue;
    const position = next.get(link.albumId) ?? 1;
    next.set(link.albumId, position + 1);
    values.push({ albumId: link.albumId, trackId: link.trackId, position });
  }
  if (values.length) await tx.insert(albumTracks).values(values).onConflictDoNothing();
}

/** Resolves and files a batch of tracks with a few statements instead of one round trip per track. */
export async function getOrCreateTracksTx(tx: Tx, inputs: TrackInput[]): Promise<number[]> {
  if (!inputs.length) return [];
  const wanted = inputs.map((input) => ({
    artistId: input.artistId,
    title: clean(input.title),
    titleNorm: norm(input.title),
    duration: trackSeconds(input.duration ?? 0),
    albumId: input.albumId ?? null,
  }));
  const keyOf = (artistId: number, titleNorm: string) => `${artistId}\n${titleNorm}`;

  const byKey = new Map<string, (typeof wanted)[number]>();
  for (const row of wanted) {
    const key = keyOf(row.artistId, row.titleNorm);
    const found = byKey.get(key);
    if (!found) byKey.set(key, { ...row });
    else {
      if (found.duration === 0) found.duration = row.duration;
      if (found.albumId === null) found.albumId = row.albumId;
    }
  }

  const known = new Map<string, { id: number; albumId: number | null; duration: number }>();
  const load = async (rows: { artistId: number; titleNorm: string }[]) => {
    const artistIds = [...new Set(rows.map((row) => row.artistId))];
    const titleNorms = [...new Set(rows.map((row) => row.titleNorm))];
    const found = await tx
      .select({
        id: tracks.id,
        artistId: tracks.artistId,
        titleNorm: tracks.titleNorm,
        albumId: tracks.albumId,
        duration: tracks.duration,
      })
      .from(tracks)
      .where(and(inArray(tracks.artistId, artistIds), inArray(tracks.titleNorm, titleNorms)));
    for (const row of found) {
      const key = keyOf(row.artistId, row.titleNorm);
      if (byKey.has(key)) known.set(key, row);
    }
  };

  const all = [...byKey.values()];
  await load(all);
  const missing = all.filter((row) => !known.has(keyOf(row.artistId, row.titleNorm)));
  if (missing.length) {
    const created = await tx
      .insert(tracks)
      .values(
        missing.map((row) => ({
          artistId: row.artistId,
          title: row.title,
          titleNorm: row.titleNorm,
          duration: row.duration,
          albumId: row.albumId,
          createdAt: now(),
        }))
      )
      .onConflictDoNothing({ target: [tracks.artistId, tracks.titleNorm] })
      .returning({
        id: tracks.id,
        artistId: tracks.artistId,
        titleNorm: tracks.titleNorm,
        albumId: tracks.albumId,
        duration: tracks.duration,
      });
    for (const row of created) known.set(keyOf(row.artistId, row.titleNorm), row);

    const raced = missing.filter((row) => !known.has(keyOf(row.artistId, row.titleNorm)));
    if (raced.length) await load(raced);
    if (raced.some((row) => !known.has(keyOf(row.artistId, row.titleNorm)))) {
      throw new Error("Track disappeared after concurrent creation");
    }
  }

  const durations = all.flatMap((row) => {
    const found = known.get(keyOf(row.artistId, row.titleNorm))!;
    return found.duration === 0 && row.duration > 0 ? [{ id: found.id, duration: row.duration }] : [];
  });
  if (durations.length) {
    const values = sql.join(
      durations.map((row) => sql`(${row.id}::int, ${row.duration}::int)`),
      sql`, `
    );
    await tx.execute(sql`
      UPDATE ${tracks} SET duration = v.duration
      FROM (VALUES ${values}) AS v(id, duration)
      WHERE ${tracks.id} = v.id AND ${tracks.duration} = 0
    `);
  }

  const albumFills = all.flatMap((row) => {
    const found = known.get(keyOf(row.artistId, row.titleNorm))!;
    return found.albumId === null && row.albumId !== null ? [{ id: found.id, albumId: row.albumId }] : [];
  });
  if (albumFills.length) {
    const values = sql.join(
      albumFills.map((row) => sql`(${row.id}::int, ${row.albumId}::int)`),
      sql`, `
    );
    await tx.execute(sql`
      UPDATE ${tracks} SET album_id = v.album_id
      FROM (VALUES ${values}) AS v(id, album_id)
      WHERE ${tracks.id} = v.id AND ${tracks.albumId} IS NULL
    `);
  }

  const links = new Map<string, { albumId: number; trackId: number }>();
  for (const row of wanted) {
    if (row.albumId === null) continue;
    const trackId = known.get(keyOf(row.artistId, row.titleNorm))!.id;
    links.set(`${row.albumId}:${trackId}`, { albumId: row.albumId, trackId });
  }
  await linkTracksTx(tx, links);

  return wanted.map((row) => known.get(keyOf(row.artistId, row.titleNorm))!.id);
}

/** An empty or missing album means none was given. */
export type TrackNames = {
  artist: string;
  track: string;
  album?: string;
  duration?: number;
  artistMbid?: string | null;
  /** The other artists credited, after the first. */
  guests?: string[];
};
/** `albumId` falls back to the album the track is already known to be on. */
export type TrackRef = { artistId: number; trackId: number; albumId: number | null };

export type ResolutionCache = { artists: Map<string, number>; albums: Map<string, number> };

async function creditTx(tx: Tx, trackId: number, lead: number, guests: string[], cache?: ResolutionCache) {
  if (!guests.length) return;
  const resolved = new Map<string, number>();
  const missing = new Map<string, string>();
  for (const name of guests) {
    const key = `${norm(name)}\n`;
    const cached = cache?.artists.get(key);
    if (cached !== undefined) resolved.set(key, cached);
    else if (!missing.has(key)) missing.set(key, name);
  }
  if (missing.size) {
    const ids = await getOrCreateArtistIdsTx(tx, [...missing.values()]);
    [...missing.keys()].forEach((key, i) => {
      resolved.set(key, ids[i]!);
      cache?.artists.set(key, ids[i]!);
    });
  }
  const rows = guests.flatMap((name, i) => {
    const artistId = resolved.get(`${norm(name)}\n`)!;
    return artistId === lead ? [] : [{ trackId, artistId, position: i + 1 }];
  });
  if (rows.length) {
    await tx.execute(sql`SET LOCAL statement_timeout = 60000`);
    try {
      await tx.insert(trackArtists).values(rows).onConflictDoNothing();
    } finally {
      await tx.execute(sql`SET LOCAL statement_timeout = DEFAULT`);
    }
  }
}

/** With `newAlbums` off, an album title nobody has used yet is ignored instead of creating a page. */
export async function resolveTrackTx(
  tx: Tx,
  names: TrackNames,
  evidence: ArtistEvidence,
  cache?: ResolutionCache,
  { newAlbums = true, skipBusyDuration = false } = {}
): Promise<TrackRef> {
  const artistKey = `${norm(names.artist)}\n${names.artistMbid ?? ""}`;
  const artistId =
    cache?.artists.get(artistKey) ?? (await getOrCreateArtistTx(tx, names.artist, names.artistMbid, evidence));
  cache?.artists.set(artistKey, artistId);
  let albumId: number | null = null;
  if (names.album) {
    const albumKey = JSON.stringify([artistId, norm(names.album)]);
    albumId =
      cache?.albums.get(albumKey) ??
      (newAlbums ? await getOrCreateAlbumTx(tx, artistId, names.album) : await findAlbumTx(tx, artistId, names.album));
    if (albumId !== null) cache?.albums.set(albumKey, albumId);
  }
  const { id: trackId, albumId: knownAlbumId } = await ensureTrackTx(
    tx,
    artistId,
    names.track,
    names.duration ?? 0,
    albumId,
    undefined,
    skipBusyDuration
  );
  await creditTx(tx, trackId, artistId, names.guests ?? [], cache);
  return { artistId, trackId, albumId: albumId ?? knownAlbumId };
}

export const resolveTrack = (names: TrackNames): Promise<TrackRef> =>
  // Playback can proceed without saving the duration; the scrobble can fill it later.
  withArtistEvidence((evidence) =>
    transact((tx) => resolveTrackTx(tx, names, evidence, undefined, { skipBusyDuration: true }))
  );

const single = async (rows: PromiseLike<{ c: number }[]>) => (await rows)[0]?.c ?? 0;

// running totals plus any imported base figures
const albumTotals = (artistId: number) =>
  db
    .select({
      albumId: userAlbums.albumId,
      listeners: count().as("listeners"),
      plays: sql<number>`COALESCE(SUM(${userAlbums.plays}), 0)`.as("plays"),
    })
    .from(userAlbums)
    .innerJoin(albums, eq(albums.id, userAlbums.albumId))
    .where(eq(albums.artistId, artistId))
    .groupBy(userAlbums.albumId)
    .as("album_totals");

const albumSizes = (artistId: number) =>
  db
    .select({ albumId: albumTracks.albumId, size: count().as("size") })
    .from(albumTracks)
    .innerJoin(albums, eq(albums.id, albumTracks.albumId))
    .where(eq(albums.artistId, artistId))
    .groupBy(albumTracks.albumId)
    .as("album_sizes");

export type AlbumAggregates = { totals: ReturnType<typeof albumTotals>; sizes: ReturnType<typeof albumSizes> };
export const albumAggregates = (artistId: number): AlbumAggregates => ({
  totals: albumTotals(artistId),
  sizes: albumSizes(artistId),
});
const albumCard = { id: albums.id, title: albums.title, image: albums.imageId };

/** Those who hide their listening are left out. */
export async function topListeners(kind: "artist" | "album" | "track", id: number, limit: number): Promise<Listener[]> {
  const open = openListener();
  if (kind === "artist") {
    return withCosmetics(
      await db
        .select({ ...publicCols, playcount: userArtists.plays })
        .from(userArtists)
        .innerJoin(users, eq(users.id, userArtists.userId))
        .where(and(eq(userArtists.artistId, id), open))
        .orderBy(desc(userArtists.plays))
        .limit(limit)
    );
  }
  if (kind === "album") {
    return withCosmetics(
      await db
        .select({ ...publicCols, playcount: userAlbums.plays })
        .from(userAlbums)
        .innerJoin(users, eq(users.id, userAlbums.userId))
        .where(and(eq(userAlbums.albumId, id), open))
        .orderBy(desc(userAlbums.plays))
        .limit(limit)
    );
  }
  return withCosmetics(
    await db
      .select({ ...publicCols, playcount: userTracks.plays })
      .from(userTracks)
      .innerJoin(users, eq(users.id, userTracks.userId))
      .where(and(eq(userTracks.trackId, id), open))
      .orderBy(desc(userTracks.plays))
      .limit(limit)
  );
}

const releases = (artistId: number, singles: boolean) =>
  and(
    eq(albums.artistId, artistId),
    singles ? eq(albums.releaseType, "single") : or(isNull(albums.releaseType), ne(albums.releaseType, "single"))
  );

export async function singleTitlesByArtist(artistIds: number[]): Promise<Map<number, string[]>> {
  const byArtist = new Map<number, string[]>();
  if (!artistIds.length) return byArtist;
  const rows = await db
    .select({ artistId: albums.artistId, title: albums.title })
    .from(albums)
    .where(and(inArray(albums.artistId, artistIds), eq(albums.releaseType, "single")));
  for (const { artistId, title } of rows) {
    const titles = byArtist.get(artistId);
    if (titles) titles.push(title);
    else byArtist.set(artistId, [title]);
  }
  return byArtist;
}

export async function releaseDates(albumIds: number[]): Promise<Map<number, string | null>> {
  if (!albumIds.length) return new Map();
  const rows = await db
    .select({ id: albums.id, releaseDate: albums.releaseDate })
    .from(albums)
    .where(inArray(albums.id, albumIds));
  return new Map(rows.map((r) => [r.id, r.releaseDate]));
}

export async function popularAlbums(
  artistId: number,
  singles: boolean,
  limit: number,
  { totals, sizes } = albumAggregates(artistId)
): Promise<ArtistAlbum[]> {
  const listeners = sql<number>`(COALESCE(${totals.listeners}, 0) + ${albums.baseListeners})`.as("listeners");
  return db
    .select({
      ...albumCard,
      releaseDate: albums.releaseDate,
      artist: artists.name,
      listeners,
      trackCount: sql<number>`COALESCE(${sizes.size}, 0)`.as("track_count"),
    })
    .from(albums)
    .innerJoin(artists, eq(artists.id, albums.artistId))
    .leftJoin(totals, eq(totals.albumId, albums.id))
    .leftJoin(sizes, eq(sizes.albumId, albums.id))
    .where(releases(artistId, singles))
    .orderBy(desc(listeners))
    .limit(limit);
}

export async function discography(
  artistId: number,
  singles: boolean,
  limit: number,
  offset: number
): Promise<{ items: ArtistAlbumWithPlays[]; total: number }> {
  const totals = albumTotals(artistId);
  const sizes = albumSizes(artistId);
  const listeners = sql<number>`(COALESCE(${totals.listeners}, 0) + ${albums.baseListeners})`.as("listeners");
  const playcount = sql<number>`(COALESCE(${totals.plays}, 0) + ${albums.basePlaycount})`.as("playcount");
  const rows = await db
    .select({
      ...albumCard,
      releaseDate: albums.releaseDate,
      artist: artists.name,
      playcount,
      listeners,
      trackCount: sql<number>`COALESCE(${sizes.size}, 0)`.as("track_count"),
      total: sql<number>`count(*) OVER ()`.as("total"),
    })
    .from(albums)
    .innerJoin(artists, eq(artists.id, albums.artistId))
    .leftJoin(totals, eq(totals.albumId, albums.id))
    .leftJoin(sizes, eq(sizes.albumId, albums.id))
    .where(releases(artistId, singles))
    .orderBy(desc(listeners), desc(playcount))
    .limit(limit)
    .offset(offset);
  return { items: rows.map(({ total, ...row }) => row), total: rows[0]?.total ?? 0 };
}

export const latestAlbum = (artistId: number, artist: string): Promise<LatestAlbum | null> =>
  first(
    db
      .select({ ...albumCard, releaseDate: albums.releaseDate, artist: sql<string>`${artist}` })
      .from(albums)
      .where(and(eq(albums.artistId, artistId), isNotNull(albums.releaseDate)))
      .orderBy(desc(albums.releaseDate))
      .limit(1)
  );

export async function otherAlbums(
  artistId: number,
  exceptAlbumId: number,
  limit: number,
  artist: string
): Promise<OtherAlbum[]> {
  const totals = albumTotals(artistId);
  const listeners = sql<number>`(COALESCE(${totals.listeners}, 0) + ${albums.baseListeners})`.as("listeners");
  return db
    .select({ ...albumCard, artist: sql<string>`${artist}`, listeners })
    .from(albums)
    .leftJoin(totals, eq(totals.albumId, albums.id))
    .where(and(eq(albums.artistId, artistId), ne(albums.id, exceptAlbumId)))
    .orderBy(desc(listeners))
    .limit(limit);
}

export const albumCount = (artistId: number, singles: boolean): Promise<number> =>
  single(db.select({ c: count() }).from(albums).where(releases(artistId, singles)));
export const trackCount = (artistId: number): Promise<number> =>
  single(db.select({ c: count() }).from(tracks).where(eq(tracks.artistId, artistId)));

type TrackListRow = {
  position: number;
  id: number;
  title: string;
  duration: number;
  playcount: number;
  listeners: number;
  loved: number;
};

export async function trackList(albumId: number, viewerId: number, limit = 200): Promise<TrackListRow[]> {
  const albumTrackIds = db
    .select({ trackId: albumTracks.trackId })
    .from(albumTracks)
    .where(eq(albumTracks.albumId, albumId));
  const stats = db
    .select({
      trackId: userTracks.trackId,
      plays: sql<number>`SUM(${userTracks.plays})`.as("plays"),
      listeners: count().as("listeners"),
    })
    .from(userTracks)
    .where(inArray(userTracks.trackId, albumTrackIds))
    .groupBy(userTracks.trackId)
    .as("stats");
  const rows = await db
    .select({
      position: albumTracks.position,
      id: tracks.id,
      title: tracks.title,
      duration: tracks.duration,
      playcount: sql<number>`(COALESCE(${stats.plays}, 0) + ${tracks.basePlaycount})`,
      listeners: sql<number>`(COALESCE(${stats.listeners}, 0) + ${tracks.baseListeners})`,
      loved: lovedBy(viewerId),
    })
    .from(albumTracks)
    .innerJoin(tracks, eq(tracks.id, albumTracks.trackId))
    .leftJoin(stats, eq(stats.trackId, tracks.id))
    .where(eq(albumTracks.albumId, albumId))
    .orderBy(albumTracks.position)
    .limit(limit);
  return rows;
}

export async function albumsWithTrack(trackId: number, artist: string, limit = 24): Promise<TrackAlbum[]> {
  const rows = await db
    .select(albumCard)
    .from(albumTracks)
    .innerJoin(albums, eq(albums.id, albumTracks.albumId))
    .where(eq(albumTracks.trackId, trackId))
    .orderBy(sql`${albums.releaseDate} desc nulls last`, desc(albums.id))
    .limit(limit);
  return rows.map((r) => ({ ...r, artist }));
}

export async function trackEngagement(
  trackId: number,
  userId: number
): Promise<{ plays: number; loved: boolean; loves: number }> {
  const row = await first(
    db
      .select({
        plays: sql<number>`COALESCE(SUM(${userTracks.plays}), 0)`,
        loved: sql<boolean>`EXISTS (
          SELECT 1 FROM ${lovedTracks} lt
          WHERE lt.user_id = ${userId} AND lt.track_id = ${trackId}
        )`,
        loves: sql<number>`(SELECT COUNT(*) FROM ${lovedTracks} lt WHERE lt.track_id = ${trackId})`,
      })
      .from(userTracks)
      .where(and(eq(userTracks.trackId, trackId), eq(userTracks.userId, userId)))
  );
  return { plays: Number(row?.plays ?? 0), loved: !!row?.loved, loves: Number(row?.loves ?? 0) };
}

export async function guestsOn(trackId: number): Promise<string[]> {
  const rows = await db
    .select({ name: artists.name })
    .from(trackArtists)
    .innerJoin(artists, eq(artists.id, trackArtists.artistId))
    .where(eq(trackArtists.trackId, trackId))
    .orderBy(trackArtists.position, artists.name);
  return rows.map((r) => r.name);
}

export const hasLoved = async (userId: number, trackId: number): Promise<boolean> => {
  const row = await first(
    db
      .select({ one: sql`1` })
      .from(lovedTracks)
      .where(and(eq(lovedTracks.userId, userId), eq(lovedTracks.trackId, trackId)))
      .limit(1)
  );
  return !!row;
};

/** Events an artist plays that start after `after`, soonest first, with the viewer's own answer to each. */
export async function eventsWithArtist(
  artistId: number,
  after: number,
  viewerId: number,
  limit: number
): Promise<EventSummary[]> {
  const answers = db
    .select({
      eventId: eventAttendance.eventId,
      going: sql<number>`COUNT(*) FILTER (WHERE ${eventAttendance.status} = 'going')`.as("going"),
      interested: sql<number>`COUNT(*) FILTER (WHERE ${eventAttendance.status} = 'interested')`.as("interested"),
    })
    .from(eventAttendance)
    .innerJoin(eventArtists, eq(eventArtists.eventId, eventAttendance.eventId))
    .innerJoin(events, eq(events.id, eventAttendance.eventId))
    .where(and(eq(eventArtists.artistId, artistId), gt(events.startsAt, after)))
    .groupBy(eventAttendance.eventId)
    .as("answers");
  const mine = db
    .select({ eventId: eventAttendance.eventId, status: eventAttendance.status })
    .from(eventAttendance)
    .innerJoin(eventArtists, eq(eventArtists.eventId, eventAttendance.eventId))
    .innerJoin(events, eq(events.id, eventAttendance.eventId))
    .where(and(eq(eventAttendance.userId, viewerId), eq(eventArtists.artistId, artistId), gt(events.startsAt, after)))
    .as("mine");
  const withArtist = db
    .select({ id: eventArtists.eventId })
    .from(eventArtists)
    .where(eq(eventArtists.artistId, artistId));
  const rows = await db
    .select({
      id: events.id,
      title: events.title,
      venue: events.venue,
      city: events.city,
      country: events.country,
      startsAt: events.startsAt,
      timezone: events.timezone,
      timeKnown: events.timeKnown,
      description: events.description,
      url: events.url,
      creator: users.username,
      source: events.source,
      going: sql<number>`COALESCE(${answers.going}, 0)`.as("going"),
      interested: sql<number>`COALESCE(${answers.interested}, 0)`.as("interested"),
      status: mine.status,
    })
    .from(events)
    .leftJoin(users, eq(users.id, events.creatorId))
    .leftJoin(answers, eq(answers.eventId, events.id))
    .leftJoin(mine, eq(mine.eventId, events.id))
    .where(and(gt(events.startsAt, after), inArray(events.id, withArtist)))
    .orderBy(asc(events.startsAt))
    .limit(limit);
  const artistsByEvent = await eventLineups(rows.map((event) => event.id));
  return rows.map((event) => ({ ...event, artists: artistsByEvent.get(event.id) ?? [] }));
}
