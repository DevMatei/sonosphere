import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import { db, transact, transactRetry } from "../db/client";
import { albumFolds, albums, albumTracks, artists, scrobbles, spotifyArtistPics, tracks } from "../db/schema";
import { getOrCreateAlbumTx, getOrCreateArtistTx, getOrCreateTrackTx, withArtistEvidence } from "../catalog/repo";
import { updateArtistMbid } from "../catalog/artist-mbid";
import { offer } from "../images/gallery";
import { clean, first, norm, now } from "../util";

type Kind = "artist" | "album" | "track";
const table = { artist: artists, album: albums, track: tracks } as const;

const CLAIM_LEASE = 15 * 60;
// an unexplained failure is tried again after this, instead of after the whole freshness window
const FAILED_RETRY = 86_400;

const unclaimed = (t: (typeof table)[Kind]) => or(isNull(t.metaClaimedAt), lt(t.metaClaimedAt, now() - CLAIM_LEASE));

/** Leases the lookup, so two processes (or two visitors) don't both fetch it. */
export async function claim(kind: Kind, id: number, staleBefore: number): Promise<boolean> {
  const t = table[kind];
  const rows = await db
    .update(t)
    .set({ metaClaimedAt: now() })
    .where(and(eq(t.id, id), or(isNull(t.metaAt), lt(t.metaAt, staleBefore)), unclaimed(t)))
    .returning({ id: t.id });
  return rows.length > 0;
}

export async function unclaim(kind: Kind, id: number): Promise<void> {
  const t = table[kind];
  await db.update(t).set({ metaClaimedAt: null }).where(eq(t.id, id));
}

export async function looked(kind: Kind, id: number): Promise<void> {
  const t = table[kind];
  await db.update(t).set({ metaAt: now(), metaClaimedAt: null }).where(eq(t.id, id));
}

/** Leaves the item stale again a day from now, for failures that may or may not last. */
export async function lookupFailed(kind: Kind, id: number, staleAfter: number): Promise<void> {
  const t = table[kind];
  const metaAt = Math.min(now(), now() - staleAfter + FAILED_RETRY);
  await db
    .update(t)
    .set({ metaAt: sql`GREATEST(COALESCE(${t.metaAt}, 0), ${metaAt})`, metaClaimedAt: null })
    .where(eq(t.id, id));
}

export const addArtist = (name: string, mbid?: string) =>
  withArtistEvidence((evidence) => transact((tx) => getOrCreateArtistTx(tx, name, mbid, evidence)));
export const addAlbum = (artistId: number, title: string, date: string | null) =>
  transact((tx) => getOrCreateAlbumTx(tx, artistId, title, date));
export const addTrack = (artistId: number, title: string, seconds: number) =>
  transact((tx) => getOrCreateTrackTx(tx, artistId, title, seconds));

export async function setArtist(
  id: number,
  { mbid, ...set }: { mbid?: string; spotifyId?: string; metaAt?: number; wdAt?: number }
): Promise<boolean> {
  if (mbid && (await transact((tx) => updateArtistMbid(tx, id, { mbid, ...set })))) return true;
  if (Object.keys(set).length) await db.update(artists).set(set).where(eq(artists.id, id));
  return !mbid;
}
export async function setAlbum(
  id: number,
  set: { mbid?: string; releaseDate?: string; coverAt?: number | null; metaAt?: number }
) {
  if (!Object.keys(set).length) return;
  await db
    .update(albums)
    .set(set.mbid ? { ...set, releaseType: null } : set)
    .where(eq(albums.id, id));
}
export async function setTrack(id: number, set: { duration?: number; metaAt?: number }) {
  if (Object.keys(set).length) await db.update(tracks).set(set).where(eq(tracks.id, id));
}

export async function attachTrack(trackId: number, albumId: number): Promise<void> {
  await transact(async (tx) => {
    const [album] = await tx
      .select({ locked: albums.tracklistLocked })
      .from(albums)
      .where(eq(albums.id, albumId))
      .for("no key update");
    if (!album || album.locked) return;
    await tx
      .update(tracks)
      .set({ albumId })
      .where(and(eq(tracks.id, trackId), isNull(tracks.albumId)));
  });
}

export const artistRow = (id: number) => first(db.select().from(artists).where(eq(artists.id, id)).limit(1));
export const albumRow = (id: number) => first(db.select().from(albums).where(eq(albums.id, id)).limit(1));
export const albumRows = (ids: number[]) => (ids.length ? db.select().from(albums).where(inArray(albums.id, ids)) : []);

const EDITION =
  /\s*(?:\(|\[|-\s)[^)\]]*(?:deluxe|edition|expanded|remaster|anniversary|bonus|special|version|explicit|extended|collector)[^)\]]*[)\]]?\s*$/;

export type CoverRow = { titleNorm: string; artistId: number; imageId?: string | null };

/** "Believe (Deluxe Edition)" without a cover of its own shows the cover of "Believe". */
export async function borrowBaseCover(id: number, known?: CoverRow): Promise<boolean> {
  const al = known ?? (await albumRow(id));
  if (!al || al.imageId) return false;
  const base = al.titleNorm.replace(EDITION, "");
  if (!base || base === al.titleNorm) return false;
  const found = await first(
    db
      .select({ imageId: albums.imageId })
      .from(albums)
      .where(and(eq(albums.artistId, al.artistId), eq(albums.titleNorm, base), isNotNull(albums.imageId)))
      .limit(1)
  );
  return found?.imageId ? offer("album", id, found.imageId) : false;
}
export const trackRow = (id: number) => first(db.select().from(tracks).where(eq(tracks.id, id)).limit(1));
export const trackAlbumCover = (id: number) =>
  first(
    db
      .select({ imageId: albums.imageId })
      .from(tracks)
      .leftJoin(albums, eq(albums.id, tracks.albumId))
      .where(eq(tracks.id, id))
      .limit(1)
  );

export const trackRows = (ids: number[]) => (ids.length ? db.select().from(tracks).where(inArray(tracks.id, ids)) : []);
export const albumByMbid = (artistId: number, mbid: string) =>
  first(
    db
      .select()
      .from(albums)
      .where(and(eq(albums.artistId, artistId), eq(albums.mbid, mbid)))
      .limit(1)
  );

/** "Song (Remix)", "Song - Remix" and "Song – Remix" are one track on the same album. */
const played = sql<boolean>`EXISTS (SELECT 1 FROM ${scrobbles} WHERE ${scrobbles.trackId} = ${tracks.id})`;

const titleKey = (s: string) => norm(s).replace(/[^\p{L}\p{N}]+/gu, "") || norm(s);
const secondsOf = (duration: number) =>
  Number.isFinite(duration) && duration > 0 && duration <= 86_400 ? Math.round(duration) : 0;

/** Tracks already on the album that the published list doesn't have (a bonus track someone scrobbled) go after it. */
export async function setTrackList(
  albumId: number,
  artistId: number,
  list: { title: string; seconds: number }[]
): Promise<void> {
  await transactRetry(async (tx) => {
    const [album] = await tx
      .select({ locked: albums.tracklistLocked })
      .from(albums)
      .where(eq(albums.id, albumId))
      .for("no key update");
    if (!album || album.locked) return;
    const listed = await tx
      .select({
        id: tracks.id,
        title: tracks.title,
        played,
        position: albumTracks.position,
      })
      .from(albumTracks)
      .innerJoin(tracks, eq(tracks.id, albumTracks.trackId))
      .where(eq(albumTracks.albumId, albumId))
      .orderBy(desc(played), asc(albumTracks.position));
    const known = new Map<string, number>();
    for (const t of listed) if (!known.has(titleKey(t.title))) known.set(titleKey(t.title), t.id);

    const pending = new Map<string, { title: string; seconds: number }>();
    for (const t of list) {
      if (known.has(titleKey(t.title))) continue;
      const titleNorm = norm(t.title);
      const entry = pending.get(titleNorm);
      if (!entry) pending.set(titleNorm, { title: t.title, seconds: secondsOf(t.seconds) });
      else if (!entry.seconds) entry.seconds = secondsOf(t.seconds);
    }

    const existing = pending.size
      ? await tx
          .select({
            id: tracks.id,
            titleNorm: tracks.titleNorm,
            duration: tracks.duration,
            albumId: tracks.albumId,
          })
          .from(tracks)
          .where(and(eq(tracks.artistId, artistId), inArray(tracks.titleNorm, [...pending.keys()])))
      : [];
    const byNorm = new Map(existing.map((t) => [t.titleNorm, t]));

    const missing = [...pending]
      .filter(([titleNorm]) => !byNorm.has(titleNorm))
      .map(([titleNorm, t]) => ({
        artistId,
        title: clean(t.title),
        titleNorm,
        duration: t.seconds,
        albumId,
        createdAt: now(),
      }));
    if (missing.length) {
      await tx
        .insert(tracks)
        .values(missing)
        .onConflictDoNothing({ target: [tracks.artistId, tracks.titleNorm] });
      const created = await tx
        .select({
          id: tracks.id,
          titleNorm: tracks.titleNorm,
          duration: tracks.duration,
          albumId: tracks.albumId,
        })
        .from(tracks)
        .where(
          and(
            eq(tracks.artistId, artistId),
            inArray(
              tracks.titleNorm,
              missing.map((t) => t.titleNorm)
            )
          )
        );
      for (const t of created) byNorm.set(t.titleNorm, t);
    }

    const resolved = new Map<string, number>();
    const durations: { id: number; seconds: number }[] = [];
    const attach: number[] = [];
    for (const [titleNorm, t] of pending) {
      const row = byNorm.get(titleNorm);
      if (!row) throw new Error("Track disappeared after concurrent creation");
      resolved.set(titleNorm, row.id);
      if (t.seconds > 0 && row.duration === 0) durations.push({ id: row.id, seconds: t.seconds });
      if (row.albumId === null) attach.push(row.id);
    }
    if (durations.length)
      await tx.execute(sql`
        UPDATE ${tracks} SET duration = v.seconds
        FROM unnest(
          ${sql.param(durations.map((d) => d.id))}::int[],
          ${sql.param(durations.map((d) => d.seconds))}::int[]
        ) AS v(id, seconds)
        WHERE ${tracks.id} = v.id AND ${tracks.duration} = 0
      `);
    if (attach.length)
      await tx
        .update(tracks)
        .set({ albumId })
        .where(and(inArray(tracks.id, attach), isNull(tracks.albumId)));

    const ids: number[] = [];
    const seen = new Set<number>();
    for (const t of list) {
      const id = known.get(titleKey(t.title)) ?? resolved.get(norm(t.title));
      if (id === undefined) throw new Error("Track disappeared after concurrent creation");
      if (!seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }

    const keys = new Set(list.map((t) => titleKey(t.title)));
    const dupes = listed.filter((t) => !t.played && !seen.has(t.id) && keys.has(titleKey(t.title))).map((t) => t.id);
    if (dupes.length)
      await tx.delete(albumTracks).where(and(eq(albumTracks.albumId, albumId), inArray(albumTracks.trackId, dupes)));
    const rest = await tx
      .select({ id: albumTracks.trackId })
      .from(albumTracks)
      .where(and(eq(albumTracks.albumId, albumId), ids.length ? notInArray(albumTracks.trackId, ids) : undefined))
      .orderBy(asc(albumTracks.position));
    const current = new Map(listed.map((track) => [track.id, track.position]));
    const positions = [
      ...ids.map((trackId, i) => ({ albumId, trackId, position: i + 1 })),
      ...rest.map((r, i) => ({ albumId, trackId: r.id, position: ids.length + i + 1 })),
    ].filter(({ trackId, position }) => current.get(trackId) !== position);
    if (positions.length)
      await tx
        .insert(albumTracks)
        .values(positions)
        .onConflictDoUpdate({
          target: [albumTracks.albumId, albumTracks.trackId],
          set: { position: sql`excluded.position` },
        });
  });
}

/** Adds the albums not filed yet (matched by name or MusicBrainz id) and returns how many. */
export async function addDiscography(
  artistId: number,
  list: { mbid: string; title: string; date: string | null }[]
): Promise<number> {
  const known = await db
    .select({ id: albums.id, titleNorm: albums.titleNorm, mbid: albums.mbid, releaseDate: albums.releaseDate })
    .from(albums)
    .where(eq(albums.artistId, artistId));
  const byId = new Map(known.map((a) => [a.id, a]));
  const byNorm = new Map(known.map((a) => [a.titleNorm, a]));
  const have = new Set(known.flatMap((a) => (a.mbid ? [a.mbid] : [])));
  const folds = await db
    .select({ titleNorm: albumFolds.titleNorm, albumId: albumFolds.albumId })
    .from(albumFolds)
    .where(eq(albumFolds.artistId, artistId));
  const folded = new Map(folds.map((f) => [f.titleNorm, f.albumId]));

  const entries = list.filter((a) => !have.has(a.mbid));
  const missing = new Map<string, { title: string; date: string | null }>();
  for (const a of entries) {
    const titleNorm = norm(a.title);
    if (byNorm.has(titleNorm) || folded.has(titleNorm) || missing.has(titleNorm)) continue;
    missing.set(titleNorm, { title: a.title, date: a.date });
  }
  if (missing.size) {
    await db
      .insert(albums)
      .values(
        [...missing].map(([titleNorm, a]) => ({
          artistId,
          title: clean(a.title),
          titleNorm,
          releaseDate: a.date,
          createdAt: now(),
        }))
      )
      .onConflictDoNothing({ target: [albums.artistId, albums.titleNorm] });
    const rows = await db
      .select({ id: albums.id, titleNorm: albums.titleNorm, mbid: albums.mbid, releaseDate: albums.releaseDate })
      .from(albums)
      .where(and(eq(albums.artistId, artistId), inArray(albums.titleNorm, [...missing.keys()])));
    for (const row of rows) {
      byId.set(row.id, row);
      byNorm.set(row.titleNorm, row);
    }
  }
  const unknownFolds = [...new Set(folded.values())].filter((id) => !byId.has(id));
  if (unknownFolds.length) {
    const rows = await db
      .select({ id: albums.id, titleNorm: albums.titleNorm, mbid: albums.mbid, releaseDate: albums.releaseDate })
      .from(albums)
      .where(inArray(albums.id, unknownFolds));
    for (const row of rows) byId.set(row.id, row);
  }

  const updates = new Map<number, { mbid: string; releaseDate: string | null }>();
  let added = 0;
  for (const a of entries) {
    const titleNorm = norm(a.title);
    const foldId = folded.get(titleNorm);
    const row = byNorm.get(titleNorm) ?? (foldId === undefined ? undefined : byId.get(foldId));
    if (!row || row.mbid) continue;
    row.mbid = a.mbid;
    row.releaseDate ||= a.date;
    updates.set(row.id, { mbid: a.mbid, releaseDate: row.releaseDate });
    added++;
  }
  if (updates.size) {
    const ids = [...updates.keys()];
    await db.execute(sql`
      UPDATE ${albums}
      SET mbid = v.mbid,
        release_date = COALESCE(v.release_date, ${albums.releaseDate}),
        release_type = null
      FROM unnest(
        ${sql.param(ids)}::int[],
        ${sql.param(ids.map((id) => updates.get(id)!.mbid))}::text[],
        ${sql.param(ids.map((id) => updates.get(id)!.releaseDate))}::text[]
      ) AS v(id, mbid, release_date)
      WHERE ${albums.id} = v.id
    `);
  }
  return added;
}

/** Albums with a MusicBrainz id but no cover that were never searched for one, oldest first. */
export const coverless = (limit: number) =>
  db
    .select({
      id: albums.id,
      mbid: albums.mbid,
      title: albums.title,
      titleNorm: albums.titleNorm,
      artistId: albums.artistId,
      spAt: albums.spAt,
      lfAt: albums.lfAt,
    })
    .from(albums)
    .where(and(isNotNull(albums.mbid), isNull(albums.imageId), isNull(albums.coverAt)))
    .orderBy(asc(albums.id))
    .limit(limit);

export async function artistNames(ids: number[]) {
  if (!ids.length) return new Map<number, string>();
  const rows = await db.select({ id: artists.id, name: artists.name }).from(artists).where(inArray(artists.id, ids));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** Found or not, Spotify isn't asked again. */
export async function spotifyAnswered(kind: Kind, id: number) {
  const t = table[kind];
  await db.update(t).set({ spAt: now() }).where(eq(t.id, id));
}

/** Artists with a MusicBrainz id and no photo that Wikidata wasn't asked about since `due`. */
export const wikidataDueArtists = (limit: number, due: number) =>
  db
    .select({ id: artists.id, mbid: artists.mbid })
    .from(artists)
    .where(and(isNull(artists.imageId), isNotNull(artists.mbid), or(isNull(artists.wdAt), lt(artists.wdAt, due))))
    .orderBy(asc(artists.id))
    .limit(limit);

export async function wikidataAnswered(ids: number[]) {
  if (ids.length) await db.update(artists).set({ wdAt: now() }).where(inArray(artists.id, ids));
}

const pic = { url: spotifyArtistPics.url, width: spotifyArtistPics.width, height: spotifyArtistPics.height };

/** By Spotify id when known, else the most followed artist of that name. */
export async function catalogueCopyPicture(spotifyId: string | null, name: string) {
  const byId = spotifyId
    ? await first(db.select(pic).from(spotifyArtistPics).where(eq(spotifyArtistPics.spotifyId, spotifyId)))
    : null;
  if (byId) return byId;
  return first(
    db
      .select(pic)
      .from(spotifyArtistPics)
      .where(eq(spotifyArtistPics.nameNorm, norm(name)))
      .orderBy(desc(spotifyArtistPics.followers))
      .limit(1)
  );
}

export const picturelessArtists = (after: number, limit: number) =>
  db
    .select({ id: artists.id, name: artists.name, spotifyId: artists.spotifyId })
    .from(artists)
    .where(and(isNull(artists.imageId), gt(artists.id, after)))
    .orderBy(asc(artists.id))
    .limit(limit);

export const picturelessArtistsById = (ids: number[]) =>
  db
    .select({ id: artists.id, name: artists.name, spotifyId: artists.spotifyId })
    .from(artists)
    .where(and(isNull(artists.imageId), inArray(artists.id, ids)));

// Entries looked up elsewhere that still lack something Spotify might have and that Spotify was never asked about.
// Wikidata goes first for artists it can be asked about.
export const spotifyDueArtists = (limit: number) =>
  db
    .select({
      id: artists.id,
      name: artists.name,
      disambig: artists.disambig,
      spotifyId: artists.spotifyId,
      mbid: artists.mbid,
      spAt: artists.spAt,
    })
    .from(artists)
    .where(
      and(
        isNull(artists.imageId),
        isNull(artists.spAt),
        isNotNull(artists.metaAt),
        or(isNull(artists.mbid), isNotNull(artists.wdAt))
      )
    )
    .orderBy(asc(artists.id))
    .limit(limit);
export const spotifyDueAlbums = (limit: number) =>
  db
    .select({ id: albums.id, artistId: albums.artistId, title: albums.title, titleNorm: albums.titleNorm })
    .from(albums)
    .where(
      and(
        isNull(albums.imageId),
        isNull(albums.spAt),
        or(isNotNull(albums.coverAt), and(isNull(albums.mbid), isNotNull(albums.metaAt)))
      )
    )
    .orderBy(asc(albums.id))
    .limit(limit);
// Keep zero literal so generic query plans can use the partial due indexes.
const incompleteTrack = or(isNull(tracks.albumId), sql`${tracks.duration} = 0`);

export const spotifyDueTracks = (limit: number) =>
  db
    .select({ id: tracks.id, artistId: tracks.artistId })
    .from(tracks)
    .where(and(isNull(tracks.spAt), isNotNull(tracks.metaAt), incompleteTrack))
    .orderBy(asc(tracks.id))
    .limit(limit);

/** Found or not, Last.fm isn't asked again. */
export async function lastfmAnswered(kind: "album" | "track", id: number) {
  const t = table[kind];
  await db.update(t).set({ lfAt: now() }).where(eq(t.id, id));
}

export const lastfmDueAlbums = (limit: number) =>
  db
    .select({ id: albums.id, artistId: albums.artistId, title: albums.title, titleNorm: albums.titleNorm })
    .from(albums)
    .where(
      and(
        isNull(albums.imageId),
        isNull(albums.lfAt),
        or(isNotNull(albums.coverAt), and(isNull(albums.mbid), isNotNull(albums.metaAt)))
      )
    )
    .orderBy(asc(albums.id))
    .limit(limit);
export const lastfmDueTracks = (limit: number) =>
  db
    .select({ id: tracks.id, artistId: tracks.artistId })
    .from(tracks)
    .where(and(isNull(tracks.lfAt), isNotNull(tracks.metaAt), incompleteTrack))
    .orderBy(asc(tracks.id))
    .limit(limit);

export const unlookedBatch = (artistLimit: number, albumLimit: number, trackLimit: number) =>
  db.execute<{ kind: Kind; id: number; artist: string | null }>(sql`
    with batch(kind, id, artist_id) as (
      (select 'artist', ${artists.id}, null::integer from ${artists}
       where ${artists.metaAt} is null and ${unclaimed(artists)} order by ${artists.id} limit ${artistLimit})
      union all
      (select 'album', ${albums.id}, ${albums.artistId} from ${albums}
       where ${albums.metaAt} is null and ${albums.mbid} is null and ${unclaimed(albums)}
       order by ${albums.id} limit ${albumLimit})
      union all
      (select 'track', ${tracks.id}, ${tracks.artistId} from ${tracks}
       where ${tracks.metaAt} is null and (${tracks.albumId} is null or ${tracks.duration} = 0) and ${unclaimed(tracks)}
       order by ${tracks.id} limit ${trackLimit})
    )
    select batch.kind, batch.id, ${artists.name} as artist
    from batch left join ${artists} on ${artists.id} = batch.artist_id
    order by case batch.kind when 'artist' then 0 when 'album' then 1 else 2 end, batch.id
  `);

export const untypedAlbums = (limit: number) =>
  db
    .select({ id: albums.id, mbid: albums.mbid })
    .from(albums)
    .where(and(isNotNull(albums.mbid), isNull(albums.releaseType)))
    .orderBy(asc(albums.id))
    .limit(limit);
export async function setReleaseTypes(types: Map<number, string>): Promise<void> {
  if (!types.size) return;
  const ids = [...types.keys()];
  await db.execute(sql`
    UPDATE ${albums}
    SET release_type = v.release_type
    FROM unnest(
      ${sql.param(ids)}::int[],
      ${sql.param(ids.map((id) => types.get(id)!))}::text[]
    ) AS v(id, release_type)
    WHERE ${albums.id} = v.id
  `);
}

export async function singlesOnAlbums(
  after: number,
  limit: number
): Promise<{ single: number; album: number | null }[]> {
  const rows = await db.execute<{ single: number; album: number | null }>(sql`
    WITH singles AS MATERIALIZED (
      SELECT id, artist_id FROM albums
      WHERE release_type = 'single' AND id > ${after}
      ORDER BY id
      LIMIT ${limit}
    )
    SELECT s.id AS single, destination.id AS album
    FROM singles s
    LEFT JOIN LATERAL (
      WITH single_tracks AS MATERIALIZED (
        SELECT track_id FROM album_tracks WHERE album_id = s.id
      )
      SELECT d.id
      FROM single_tracks st
      JOIN album_tracks dt ON dt.track_id = st.track_id
      JOIN albums d ON d.id = dt.album_id
      WHERE d.artist_id = s.artist_id AND d.release_type IN ('album', 'ep')
      GROUP BY d.id
      HAVING count(*) = (SELECT count(*) FROM single_tracks)
      ORDER BY d.release_type = 'ep', d.release_date NULLS LAST, d.id
      LIMIT 1
    ) destination ON true
    ORDER BY s.id`);
  return [...rows];
}
