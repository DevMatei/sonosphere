import { and, asc, count, eq, exists, gt, inArray, isNull, sql } from "drizzle-orm";
import { db, transact, type Tx } from "../db/client";
import { albums, albumTracks, artists, recordingMbids, scrobbles, tracks } from "../db/schema";
import { firstCredits } from "../metadata/mbdb";
import { inParallel, norm } from "../util";
import { getOrCreateAlbumTx, getOrCreateArtistTx, withArtistEvidence } from "./repo";
import { updateArtistMbid } from "./artist-mbid";
import { logger } from "../../shared/log";

const log = logger("catalog-split");

type Plan = { artistId: number; name: string; mbid: string | null; keep: string; move: Map<string, number[]> };

/**
 * Artists whose listened recordings MusicBrainz credits to more than one artist of their name. The one most of those
 * plays are of keeps the bare name; the tracks of each other one are to move to an artist of their own.
 */
export async function plans(): Promise<Plan[]> {
  const found: Plan[] = [];
  const size = 128;
  let after = 0;
  for (;;) {
    const candidates = db
      .select({ id: artists.id })
      .from(artists)
      .where(
        and(
          gt(artists.id, after),
          eq(artists.disambig, ""),
          exists(
            db
              .select({ id: tracks.id })
              .from(tracks)
              .innerJoin(recordingMbids, eq(recordingMbids.trackId, tracks.id))
              .where(eq(tracks.artistId, artists.id))
          )
        )
      )
      .orderBy(asc(artists.id))
      .limit(size);
    const links = await db
      .select({
        recording: recordingMbids.mbid,
        trackId: tracks.id,
        artistId: artists.id,
        name: artists.name,
        nameNorm: artists.nameNorm,
        mbid: artists.mbid,
      })
      .from(recordingMbids)
      .innerJoin(tracks, eq(tracks.id, recordingMbids.trackId))
      .innerJoin(artists, eq(artists.id, tracks.artistId))
      .where(inArray(artists.id, candidates))
      .orderBy(asc(artists.id), asc(tracks.id), asc(recordingMbids.mbid));
    if (!links.length) return found;
    found.push(...(await planPage(links)));
    if (new Set(links.map((link) => link.artistId)).size < size) return found;
    after = links.at(-1)!.artistId;
  }
}

type RecordingLink = {
  recording: string;
  trackId: number;
  artistId: number;
  name: string;
  nameNorm: string;
  mbid: string | null;
};

async function planPage(links: RecordingLink[]): Promise<Plan[]> {
  const credits = await firstCredits([...new Set(links.map((l) => l.recording))]);

  // a credit under another name ("Metallica & Lou Reed") is a different artist entry, not one of this name
  const heard = new Map<number, Set<string>>();
  for (const l of links) {
    const c = credits.get(l.recording);
    if (!c || norm(c.name) !== l.nameNorm) continue;
    if (!heard.has(l.trackId)) heard.set(l.trackId, new Set());
    heard.get(l.trackId)!.add(c.mbid);
  }
  const byArtist = new Map<number, { link: (typeof links)[number]; tracks: Map<string, number[]> }>();
  for (const l of links) {
    const ids = heard.get(l.trackId);
    if (ids?.size !== 1) continue;
    const id = [...ids][0]!;
    const a = byArtist.get(l.artistId) ?? { link: l, tracks: new Map() };
    byArtist.set(l.artistId, a);
    const list = a.tracks.get(id) ?? [];
    if (!list.includes(l.trackId)) list.push(l.trackId);
    a.tracks.set(id, list);
  }
  const split = [...byArtist.values()].filter((a) => a.tracks.size > 1 || !a.tracks.has(a.link.mbid ?? ""));
  const trackIds = split.flatMap((a) => [...a.tracks.values()].flat());
  const plays = new Map<number, number>();
  for (let i = 0; i < trackIds.length; i += 5000) {
    const rows = await db
      .select({ trackId: scrobbles.trackId, n: count() })
      .from(scrobbles)
      .where(inArray(scrobbles.trackId, trackIds.slice(i, i + 5000)))
      .groupBy(scrobbles.trackId);
    for (const r of rows) plays.set(r.trackId, r.n);
  }

  return split.flatMap(({ link, tracks: heardTracks }) => {
    const weight = (id: string) =>
      heardTracks.get(id)!.reduce((sum, t) => sum + (plays.get(t) ?? 0), 0) + (id === link.mbid ? 0.5 : 0);
    const keep = [...heardTracks.keys()].sort((a, b) => weight(b) - weight(a))[0]!;
    const move = new Map([...heardTracks].filter(([id]) => id !== keep));
    if (keep === link.mbid && !move.size) return [];
    return [{ artistId: link.artistId, name: link.name, mbid: link.mbid, keep, move }];
  });
}

const values = (pairs: { src: number; dst: number }[]) =>
  sql.join(
    pairs.map((p) => sql`(${p.src}::int, ${p.dst}::int)`),
    sql`, `
  );

/** Moves the tracks with their plays; an album goes along when nothing of the artist's is left on it. */
async function moveTracksTx(tx: Tx, from: number, to: number, ids: number[]) {
  const theirs = await tx.select({ titleNorm: tracks.titleNorm }).from(tracks).where(eq(tracks.artistId, to));
  const taken = new Set(theirs.map((t) => t.titleNorm));
  const rows = await tx
    .select({ id: tracks.id, titleNorm: tracks.titleNorm, albumId: tracks.albumId })
    .from(tracks)
    .where(and(inArray(tracks.id, ids), eq(tracks.artistId, from)));
  const moving = rows.filter((t) => !taken.has(t.titleNorm)).map((t) => t.id);
  if (!moving.length) return { tracks: [], albums: [] };
  await tx.update(tracks).set({ artistId: to }).where(inArray(tracks.id, moving));
  await tx.update(scrobbles).set({ artistId: to }).where(inArray(scrobbles.trackId, moving));

  const played = await tx
    .selectDistinct({ albumId: scrobbles.albumId })
    .from(scrobbles)
    .where(inArray(scrobbles.trackId, moving));
  const listed = await tx
    .select({ albumId: albumTracks.albumId })
    .from(albumTracks)
    .where(inArray(albumTracks.trackId, moving));
  const albumIds = [...new Set([...rows, ...played, ...listed].map((r) => r.albumId).filter((a) => a !== null))];
  if (!albumIds.length) return { tracks: moving, albums: [] };

  const owned = await tx
    .select({ id: albums.id, title: albums.title, titleNorm: albums.titleNorm })
    .from(albums)
    .where(and(inArray(albums.id, albumIds), eq(albums.artistId, from)));
  if (!owned.length) return { tracks: moving, albums: [] };

  const keptTracks = await tx
    .selectDistinct({ albumId: tracks.albumId })
    .from(tracks)
    .where(and(eq(tracks.artistId, from), inArray(tracks.albumId, albumIds)));
  const keptPlays = await tx
    .selectDistinct({ albumId: scrobbles.albumId })
    .from(scrobbles)
    .where(and(eq(scrobbles.artistId, from), inArray(scrobbles.albumId, albumIds)));
  const keptListed = await tx
    .selectDistinct({ albumId: albumTracks.albumId })
    .from(albumTracks)
    .innerJoin(tracks, eq(tracks.id, albumTracks.trackId))
    .where(and(eq(tracks.artistId, from), inArray(albumTracks.albumId, albumIds)));
  const kept = new Set([...keptTracks, ...keptPlays, ...keptListed].map((r) => r.albumId));
  const titleNorms = [...new Set(owned.map((a) => a.titleNorm))];
  const twins = await tx
    .select({ id: albums.id, titleNorm: albums.titleNorm })
    .from(albums)
    .where(and(eq(albums.artistId, to), inArray(albums.titleNorm, titleNorms)));
  const twinOf = new Map(twins.map((t) => [t.titleNorm, t.id]));
  const ownedById = new Map(owned.map((a) => [a.id, a]));

  const direct = albumIds.filter((id) => {
    const album = ownedById.get(id);
    return album !== undefined && !kept.has(id) && !twinOf.has(album.titleNorm);
  });
  const directSet = new Set(direct);
  if (direct.length) await tx.update(albums).set({ artistId: to }).where(inArray(albums.id, direct));

  const refile = albumIds.flatMap((id) => {
    const album = ownedById.get(id);
    return album && !directSet.has(id) ? [album] : [];
  });
  const dstOf = new Map<number, number>();
  for (const album of refile) {
    const twin = twinOf.get(album.titleNorm);
    dstOf.set(album.id, twin ?? (await getOrCreateAlbumTx(tx, to, album.title)));
  }
  const pairs = refile.map((album) => ({ src: album.id, dst: dstOf.get(album.id)! }));
  if (pairs.length) {
    const mapping = values(pairs);
    await tx.execute(sql`
      UPDATE album_tracks AS at
      SET album_id = m.dst
      FROM (VALUES ${mapping}) AS m(src, dst)
      WHERE at.album_id = m.src
        AND at.track_id = ANY(${moving}::int[])
        AND NOT EXISTS (
          SELECT 1 FROM album_tracks AS there WHERE there.album_id = m.dst AND there.track_id = at.track_id
        )
    `);
    await tx.execute(sql`
      DELETE FROM album_tracks AS at
      USING (VALUES ${mapping}) AS m(src, dst)
      WHERE at.album_id = m.src
        AND at.track_id = ANY(${moving}::int[])
        AND EXISTS (
          SELECT 1 FROM album_tracks AS there WHERE there.album_id = m.dst AND there.track_id = at.track_id
        )
    `);
    await tx.execute(sql`
      UPDATE tracks
      SET album_id = m.dst
      FROM (VALUES ${mapping}) AS m(src, dst)
      WHERE tracks.album_id = m.src AND tracks.id = ANY(${moving}::int[])
    `);
    await tx.execute(sql`
      UPDATE scrobbles
      SET album_id = m.dst
      FROM (VALUES ${mapping}) AS m(src, dst)
      WHERE scrobbles.album_id = m.src AND scrobbles.track_id = ANY(${moving}::int[])
    `);
  }

  const moved = albumIds.flatMap((albumId) => {
    if (directSet.has(albumId)) return [{ albumId, to: albumId }];
    const dst = dstOf.get(albumId);
    return dst === undefined ? [] : [{ albumId, to: dst }];
  });
  return { tracks: moving, albums: moved };
}

export async function apply(p: Plan) {
  return withArtistEvidence((evidence) =>
    transact(async (tx) => {
      if (p.keep !== p.mbid) {
        const expected = p.mbid === null ? isNull(artists.mbid) : eq(artists.mbid, p.mbid);
        if (!(await updateArtistMbid(tx, p.artistId, { mbid: p.keep, metaAt: null }, expected))) {
          throw new Error(`Could not assign ${p.keep} to artist ${p.artistId}`);
        }
      }
      const out = [];
      for (const [mbid, ids] of p.move) {
        const to = await getOrCreateArtistTx(tx, p.name, mbid, evidence);
        if (to === p.artistId) throw new Error(`no artist of its own for ${mbid}`);
        out.push({ mbid, to, ...(await moveTracksTx(tx, p.artistId, to, ids)) });
      }
      return out;
    })
  );
}

const CONCURRENCY = 2;

export async function applyAll(found: Plan[], run: (p: Plan) => Promise<unknown> = apply): Promise<void> {
  await inParallel(
    CONCURRENCY,
    found.map((p) => async () => {
      const record = {
        artistId: p.artistId,
        name: p.name,
        mbid: p.mbid,
        keep: p.keep,
        move: Object.fromEntries(p.move),
      };
      try {
        log.info("Artist split applied", { ...record, done: await run(p) });
      } catch (e) {
        log.error("Artist split failed", { ...record, error: String(e) });
      }
    })
  );
}

if (import.meta.main) {
  const go = process.argv.includes("--apply");
  const found = await plans();
  if (!go) {
    for (const p of found) {
      log.info("Artist split plan", {
        artistId: p.artistId,
        name: p.name,
        mbid: p.mbid,
        keep: p.keep,
        move: Object.fromEntries(p.move),
      });
    }
  } else {
    await applyAll(found);
  }
  process.exit(0);
}
