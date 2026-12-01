import { correct, mbidOfAlbum, mbidOfArtist } from "../corrections/service";
import { HttpError, type Viewer } from "../http";
import { hasRoom, offer } from "../images/gallery";
import { saveImage, saveRemoteArt, saveRemoteImage } from "../images/repo";
import { convert } from "../images/process";
import { attempt, exclusive, getJson, setAdd, setClaim, setFinish, setJson } from "../kv";
import { listeningChanged } from "../realtime";
import { isStaff } from "../site/roles";
import { isTransientS3 } from "../storage/retry";
import { digest, isNetworkError, norm, now } from "../util";
import * as Sentry from "@sentry/bun";
import {
  findAlbum,
  findArtist,
  findTrack,
  type AlbumWithArtist,
  type Artist,
  type TrackWithArtist,
} from "../catalog/repo";
import * as repo from "./repo";
import * as src from "./sources";
import * as mbdb from "./mbdb";
import { singlesBackfill } from "./singles";
import { WANTED } from "./wanted";

const MONTH = 30 * 86400;
const DAY = 86400_000;
const LOOKUP_LEASE = 30_000;
const REFRESH_COOLDOWN = 60_000;

const allowed = (u: Viewer | null): u is Viewer => !!u && !u.banned && (!!u.emailVerifiedAt || isStaff(u));
const quota = (u: Viewer) => attempt(`meta-user:${u.id}`, 120, 3600_000, true);

const missKey = (kind: string, key: string) => `meta-miss:${kind}:${key}`;
const aliasKey = (kind: string, key: string) => `meta-alias:${kind}:${key}`;

// one lookup per name at a time in this process; a second visitor waits for the first
const inFlight = new Map<string, Promise<unknown>>();
function once<T>(key: string, job: () => Promise<T>): Promise<T> {
  const running = inFlight.get(key);
  if (running) return running as Promise<T>;
  const p = job().finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

const quiet = (what: string) => (e: unknown) => {
  if (e instanceof src.Busy) return;
  if (e instanceof HttpError && e.status < 500) return;
  console.error(`metadata (${what}):`, e);
  Sentry.captureException(e);
};
/** Runs a claimed lookup; only a finished one counts as fresh, and a passing failure frees it at once. */
async function lookup(kind: "artist" | "album" | "track", id: number, fill: () => Promise<void>) {
  try {
    await fill();
  } catch (e) {
    if (e instanceof src.Busy || isNetworkError(e) || isTransientS3(e)) await repo.unclaim(kind, id);
    else await repo.lookupFailed(kind, id, MONTH);
    throw e;
  }
  await repo.looked(kind, id);
}
const later = (what: string, job: () => Promise<unknown>) => {
  job().catch(quiet(what));
};

async function storeCover(
  albumId: number,
  mbid: string,
  of: "release-group" | "release" = "release-group"
): Promise<boolean> {
  const bytes = await src.coverArt(mbid, of);
  return bytes ? saveCover(albumId, bytes) : false;
}

async function saveCover(albumId: number, bytes: Uint8Array): Promise<boolean> {
  try {
    const id = await saveImage(await convert(bytes), null);
    return await offer("album", albumId, id);
  } catch (e) {
    // 503: today's storage allowance is used up; any other refusal: not a usable picture
    if (e instanceof HttpError && e.status === 503) throw new src.Busy("storage");
    if (e instanceof HttpError) return false;
    // storage failed even after retries: not an answer about the cover, so search this album again later
    if (isTransientS3(e)) throw new src.Busy("s3");
    throw e;
  }
}
const showPicture = (p: src.Picture) => saveRemoteImage(p.url, p.width, p.height);

async function offerWikidataPhoto(artistId: number, url: string) {
  const imageId = digest(url).slice(0, 32);
  await saveRemoteArt(imageId, url);
  await offer("artist", artistId, imageId);
}

/** Undefined when Spotify couldn't be asked now: the entry stays unasked and is asked again later. */
async function askSpotify<T>(
  kind: "artist" | "album" | "track",
  id: number,
  spAt: number | null,
  ask: () => Promise<T | null>
): Promise<T | null | undefined> {
  if (spAt) return null;
  try {
    const r = await ask();
    await repo.spotifyAnswered(kind, id);
    return r;
  } catch (e) {
    quiet(`spotify ${kind} ${id}`)(e);
    return undefined;
  }
}
async function askLastfm<T>(
  kind: "album" | "track",
  id: number,
  lfAt: number | null,
  ask: () => Promise<T | null>
): Promise<T | null | undefined> {
  if (lfAt) return null;
  try {
    const r = await ask();
    await repo.lastfmAnswered(kind, id);
    return r;
  } catch (e) {
    quiet(`lastfm ${kind} ${id}`)(e);
    return undefined;
  }
}
/** One Last.fm album lookup per album however many steps need it. */
function albumOnLastfm(id: number, lfAt: number | null, artist: string, title: string) {
  let asked: Promise<src.LfAlbum | null> | null = null;
  return () => (asked ??= askLastfm("album", id, lfAt, () => src.lfAlbum(artist, title)).then((r) => r ?? null));
}
const noLastfm = async () => null;
function albumOnSpotify(id: number, spAt: number | null, artist: string, title: string) {
  let asked: Promise<src.SpAlbum | null> | null = null;
  return () => (asked ??= askSpotify("album", id, spAt, () => src.spAlbum(artist, title)).then((r) => r ?? null));
}

/** The Cover Art Archive first (by MusicBrainz id, else via Last.fm's release), then Last.fm's picture, then Spotify's. */
async function findCover(
  albumId: number,
  mbid: string | null,
  spotify: () => Promise<src.SpAlbum | null>,
  lastfm: () => Promise<src.LfAlbum | null>,
  row?: repo.CoverRow
): Promise<void> {
  if (await getJson<number>(COVERS_PAUSED)) return;
  if (!(await hasRoom("album", albumId))) return;
  await repo.setAlbum(albumId, { coverAt: now() });
  try {
    if (mbid && (await storeCover(albumId, mbid))) return;
    if (!mbid && (await viaLastfmRelease(albumId, await lastfm()))) return;
  } catch (e) {
    if (!(e instanceof src.Busy)) throw e;
    // not an answer about the cover: search again once the source is free
    await repo.setAlbum(albumId, { coverAt: null });
    // out of storage for today: covers wait an hour, and this album is searched again then
    if (e.message === "storage") await setJson(COVERS_PAUSED, 1, 3600_000);
    return;
  }
  const lf = await lastfm();
  if (lf?.picture && (await offer("album", albumId, await showPicture(lf.picture)))) return;
  const s = await spotify();
  if (s?.picture && (await offer("album", albumId, await showPicture(s.picture)))) return;
  await repo.borrowBaseCover(albumId, row);
}
const COVERS_PAUSED = "meta-pause:covers";

/** Notes the MusicBrainz album of the release Last.fm links, so its date and track list can come from there next time. */
async function viaLastfmRelease(albumId: number, lf: src.LfAlbum | null): Promise<boolean> {
  if (!lf?.mbid) return false;
  const rg = src.mbLocal() ? await mbdb.releaseGroupOf(lf.mbid).catch(() => null) : null;
  if (rg) {
    await repo.setAlbum(albumId, { mbid: rg });
    if (await storeCover(albumId, rg)) return true;
  }
  return storeCover(albumId, lf.mbid, "release");
}

async function artistMbid(a: { mbid: string | null; name: string }): Promise<string | null> {
  if (a.mbid) return a.mbid;
  const corrected = mbidOfArtist(a.name);
  if (corrected) return corrected;
  const mb = await src.mbArtist(a.name);
  if (mb?.mbid) return mb.mbid;
  const lf = await src.lfArtist(a.name).catch(() => null);
  return lf?.mbid || null;
}

async function fillArtist(id: number): Promise<void> {
  await lookup("artist", id, async () => {
    const a = await repo.artistRow(id);
    if (!a) return;
    let mbid = await artistMbid(a);
    if (mbid && mbid !== a.mbid && !(await repo.setArtist(id, { mbid }))) {
      mbid = (await repo.artistRow(id))?.mbid ?? null;
    }
    if (!a.imageId) await artistPhoto(a, mbid);
    // their covers come from the background loop
    if (mbid) await repo.addDiscography(id, await src.mbDiscography(mbid));
  });
}

/** True when the copy of Spotify's catalogue has a picture; it knows no artist newer than early 2025. */
async function fromCatalogueCopy(a: { id: number; name: string; spotifyId: string | null }, mbid: string | null) {
  const spotifyId = a.spotifyId || (mbid && src.mbLocal() ? await src.mbSpotifyId(mbid) : null);
  const p = await repo.catalogueCopyPicture(spotifyId, a.name);
  if (p) await offer("artist", a.id, await showPicture(p));
  return !!p;
}

/** From the catalogue copy, else Wikidata by MusicBrainz id, else Spotify (by the Spotify id MusicBrainz links, else by name). */
async function artistPhoto(
  a: { id: number; name: string; disambig: string; spotifyId: string | null; spAt: number | null },
  mbid: string | null
) {
  // Wikidata and Spotify are independent, so both start while the catalogue copy is checked.
  const wikidata = mbid
    ? src.wikiPhotos([mbid]).then(
        (m) => m.get(mbid) ?? null,
        (e) => {
          quiet(`wikidata artist ${a.id}`)(e);
          return undefined;
        }
      )
    : Promise.resolve(undefined);
  const spotify = askSpotify("artist", a.id, a.spAt, async () => {
    const spotifyId = a.spotifyId || (mbid ? await src.mbSpotifyId(mbid) : null);
    // a search by name finds the better known artist of it
    if (!spotifyId && a.disambig) return null;
    return src.spArtist(a.name, spotifyId);
  });
  if (await fromCatalogueCopy(a, mbid)) return;
  const found = await wikidata;
  if (found !== undefined) {
    if (found) await offerWikidataPhoto(a.id, found.url);
    await repo.setArtist(a.id, { wdAt: now() });
  }
  if (found) return;
  const s = await spotify;
  if (!s) return;
  if (s.picture) await offer("artist", a.id, await showPicture(s.picture));
  await repo.setArtist(a.id, { spotifyId: s.id });
}

async function fillAlbum(id: number, artist: string, hint?: src.MbAlbum | null, row?: AlbumRow): Promise<void> {
  await lookup("album", id, async () => {
    const al = row ?? (await repo.albumRow(id));
    if (!al) return;
    const found = hint !== undefined ? hint : al.mbid ? null : await src.mbAlbum(artist, al.title);
    const mbid = al.mbid || mbidOfAlbum(artist, al.title) || found?.mbid || null;
    const date = al.releaseDate || found?.date || undefined;
    await repo.setAlbum(id, {
      ...(mbid && mbid !== al.mbid ? { mbid } : {}),
      ...(date && date !== al.releaseDate ? { releaseDate: date } : {}),
    });
    const spotify = albumOnSpotify(id, al.spAt, artist, al.title);
    const lastfm = albumOnLastfm(id, al.lfAt, artist, al.title);
    if (!al.tracklistLocked) {
      let list = mbid ? await src.mbTrackList(mbid) : [];
      if (!list.length) {
        // Both sources are independent, so ask them together and keep the first non-empty list.
        const [lf, sp] = await Promise.all([lastfm(), spotify()]);
        list = lf?.tracks ?? [];
        if (!list.length && sp) {
          list = await src.spTrackList(sp.id).catch((e) => {
            quiet(`album ${id} tracks`)(e);
            return [];
          });
        }
      }
      if (list.length) await repo.setTrackList(id, al.artistId, list);
    }
    if (!al.imageId) await findCover(id, mbid, spotify, lastfm, al);
  });
}

async function fillTrack(id: number, artist: string, row?: TrackRow): Promise<void> {
  await lookup("track", id, async () => {
    const t = row ?? (await repo.trackRow(id));
    if (!t || (t.duration && t.albumId)) return;
    // a track filed with its album (from a scrobble) shows that album's cover: fill the album if nobody has
    if (t.albumId && (await repo.claim("album", t.albumId, now() - MONTH))) await fillAlbum(t.albumId, artist);
    const mb = await src.mbTrack(artist, t.title);
    let lf: src.LfTrack | null = null;
    if (!mb?.album || !mb.seconds)
      lf = (await askLastfm("track", id, t.lfAt, () => src.lfTrack(artist, t.title))) ?? null;
    let sp: Awaited<ReturnType<typeof src.spTrack>> = null;
    if (!mb && !lf?.album) sp = (await askSpotify("track", id, t.spAt, () => src.spTrack(artist, t.title))) ?? null;
    const seconds = mb?.seconds || lf?.seconds || sp?.seconds || 0;
    if (!t.duration && seconds) await repo.setTrack(id, { duration: seconds });
    if (t.albumId) return;
    const albumId =
      mb?.album || !lf?.album
        ? await fileAlbum(t.artistId, artist, mb?.album ?? null, sp?.album ?? null)
        : await lastfmAlbum(t.artistId, artist, lf.album);
    if (albumId) await repo.attachTrack(id, albumId);
  });
}

/** Files the album Last.fm says a track is on, with its cover when Last.fm has one. */
async function lastfmAlbum(artistId: number, artist: string, al: NonNullable<src.LfTrack["album"]>): Promise<number> {
  const id = await repo.addAlbum(artistId, al.title, null);
  const row = await repo.albumRow(id);
  if (row && !row.imageId && al.picture) {
    await offer("album", id, await showPicture(al.picture));
    await repo.setAlbum(id, { coverAt: now() });
  }
  if (await repo.claim("album", id, now() - MONTH)) await fillAlbum(id, artist);
  return id;
}

/** Files the album a track was found on, with its track list and cover. */
async function fileAlbum(
  artistId: number,
  artist: string,
  mb: src.MbAlbum | null,
  sp: src.SpAlbum | null
): Promise<number | null> {
  if (mb) {
    const id = (await repo.albumByMbid(artistId, mb.mbid))?.id ?? (await repo.addAlbum(artistId, mb.title, mb.date));
    if (await repo.claim("album", id, now() - MONTH)) await fillAlbum(id, artist, mb);
    return id;
  }
  if (!sp) return null;
  const id = await repo.addAlbum(artistId, sp.title, sp.date);
  if (!(await repo.claim("album", id, now() - MONTH))) return id;
  await lookup("album", id, async () => {
    const al = await repo.albumRow(id);
    if (al && !al.tracklistLocked) {
      const list = await src.spTrackList(sp.id);
      if (list.length) await repo.setTrackList(id, artistId, list);
    }
    if (al && !al.imageId) await findCover(id, null, async () => sp, albumOnLastfm(id, al.lfAt, artist, sp.title), al);
  });
  return id;
}

const coverTimers = globalThis as {
  __spinNowPlayingCovers?: Map<number, ReturnType<typeof setTimeout>>;
};
const pendingCovers = (coverTimers.__spinNowPlayingCovers ??= new Map());

export function coverNowPlaying(userId: number, trackId: number): void {
  clearTimeout(pendingCovers.get(userId));
  const timer = setTimeout(() => {
    pendingCovers.delete(userId);
    later(`now playing ${trackId}`, async () => {
      const found = await once(`cover-now:${trackId}`, async () => {
        const before = await repo.trackAlbumCover(trackId);
        if (!before || before.imageId) return false;
        const track = await repo.trackRow(trackId);
        if (!track) return false;
        await fillWantedTrack(track, now() - MONTH, new Map());
        return !!(await repo.trackAlbumCover(trackId))?.imageId;
      });
      if (found) listeningChanged(userId, "scrobbles");
    });
  }, 1500);
  pendingCovers.set(userId, timer);
}

/** Refreshes an entry in the background when the viewer may trigger lookups and it is due. */
export function refresh(viewer: Viewer | null, kind: "artist", row: Artist): void;
export function refresh(viewer: Viewer | null, kind: "album", row: AlbumWithArtist): void;
export function refresh(viewer: Viewer | null, kind: "track", row: TrackWithArtist): void;
export function refresh(
  viewer: Viewer | null,
  kind: "artist" | "album" | "track",
  row: Artist | AlbumWithArtist | TrackWithArtist
): void {
  if (!allowed(viewer) || (row.metaAt && row.metaAt > now() - MONTH)) return;
  const key = `meta-refresh:${kind}:${row.id}`;
  later(`${kind} ${row.id}`, () =>
    once(key, () =>
      exclusive(key, LOOKUP_LEASE, async () => {
        if (await getJson<number>(key)) return;
        if (!(await quota(viewer)) || !(await repo.claim(kind, row.id, now() - MONTH))) return;
        try {
          if (kind === "artist") await fillArtist(row.id);
          else if (kind === "album") await fillAlbum(row.id, (row as AlbumWithArtist).artist);
          else await fillTrack(row.id, (row as TrackWithArtist).artist);
        } finally {
          await setJson(key, 1, REFRESH_COOLDOWN);
        }
      })
    )
  );
}

/** When the lookup ends in "not found" and the viewer may trigger lookups, tries to file the entry from outside. */
async function orImport<T>(
  viewer: Viewer | null,
  lookup: () => Promise<T>,
  kind: string,
  key: string,
  fetch: () => Promise<T | null>
): Promise<T> {
  try {
    return await lookup();
  } catch (e) {
    if (!(e instanceof HttpError) || e.status !== 404 || !allowed(viewer) || !key.replace(/\n/g, "").trim()) throw e;
    const imported = await once(`meta-import:${kind}:${key}`, () => importOnce(viewer, lookup, kind, key, fetch));
    if (!imported) throw e;
    return imported;
  }
}

async function importOnce<T>(
  viewer: Viewer,
  lookup: () => Promise<T>,
  kind: string,
  key: string,
  fetch: () => Promise<T | null>
): Promise<T | null> {
  const miss = missKey(kind, key);
  if (await getJson<number>(miss)) return null;
  // This process's visitors share the running import through `once`. When another process holds the lease
  // the visitor gets the original 404 at once and finds the entry on a later visit, instead of blocking.
  const result = await exclusive(`meta-import:${kind}:${key}`, LOOKUP_LEASE, async () => {
    try {
      return { found: await lookup() };
    } catch (e) {
      if (!(e instanceof HttpError) || e.status !== 404) throw e;
    }
    if ((await getJson<number>(miss)) || !(await quota(viewer))) return { found: null };
    try {
      const found = await fetch();
      if (!found) await setJson(miss, 1, DAY);
      return { found };
    } catch (e) {
      quiet(`${kind} lookup`)(e);
      return { found: null };
    }
  });
  return result?.found ?? null;
}

const aliasReads = new Map<string, { result: Promise<string[] | null>; expires: number }>();
const ALIAS_CACHE_TTL = 5_000;
const ALIAS_CACHE_LIMIT = 1024;

/** Remembers a name filed under another spelling (e.g. "beatles" as "The Beatles"), so it isn't looked up again. */
async function alias(kind: string, key: string, to: string[]) {
  const k = aliasKey(kind, key);
  await setJson(k, to, MONTH * 1000);
  aliasReads.delete(k);
}

export async function aliasOf(kind: "artist" | "album" | "track", names: (string | null)[]) {
  const key = aliasKey(kind, names.map((n) => norm(n || "")).join("\n"));
  const cached = aliasReads.get(key);
  const time = Date.now();
  if (cached && cached.expires > time) return cached.result;

  const entry = { result: getJson<string[]>(key), expires: time + ALIAS_CACHE_TTL };
  aliasReads.delete(key);
  aliasReads.set(key, entry);
  if (aliasReads.size > ALIAS_CACHE_LIMIT) aliasReads.delete(aliasReads.keys().next().value!);
  try {
    return await entry.result;
  } catch (error) {
    if (aliasReads.get(key) === entry) aliasReads.delete(key);
    throw error;
  }
}

const fillArtistLater = (artistId: number) =>
  later(`artist ${artistId}`, async () => {
    if (await repo.claim("artist", artistId, now() - MONTH)) await fillArtist(artistId);
  });

export async function artistOrImport(
  name: string,
  viewer: Viewer | null,
  lookup: () => Promise<Artist>
): Promise<Artist> {
  const key = norm(name);
  return orImport(viewer, lookup, "artist", key, async () => {
    const mb = await src.mbArtist(name);
    const sp = !mb ? await src.spArtist(name) : null;
    const canonical = mb?.name || sp?.name;
    if (!canonical) return null;
    const id = await repo.addArtist(canonical, mb?.mbid);
    await repo.setArtist(id, { ...(sp ? { spotifyId: sp.id } : {}), metaAt: now() });
    if (sp?.picture) await offer("artist", id, await showPicture(sp.picture));
    // the photo and albums before the page shows, so it isn't empty; covers follow in the background
    await fillArtist(id).catch(quiet(`artist ${id}`));
    const artist = await repo.artistRow(id);
    if (artist && artist.nameNorm !== key) await alias("artist", key, [artist.name]);
    return artist;
  });
}

export async function albumOrImport(
  artist: string,
  title: string,
  viewer: Viewer | null,
  lookup: () => Promise<AlbumWithArtist>
): Promise<AlbumWithArtist> {
  const key = `${norm(artist)}\n${norm(title)}`;
  return orImport(viewer, lookup, "album", key, async () => {
    const fixed = correct(artist, "").artist || artist;
    const mb = await src.mbAlbum(fixed, title);
    const sp = !mb ? await src.spAlbum(fixed, title) : null;
    const found = mb ?? sp;
    if (!found) return null;
    const artistName = (await findArtist(fixed))?.name || found.artist || fixed;
    const artistId = await repo.addArtist(artistName);
    const id = await fileAlbum(artistId, artistName, mb, sp);
    const row = id ? await repo.albumRow(id) : null;
    if (!row) return null;
    fillArtistLater(artistId);
    if (norm(artistName) !== norm(artist) || norm(row.title) !== norm(title))
      await alias("album", key, [artistName, row.title]);
    return findAlbum(artistName, row.title);
  });
}

export async function trackOrImport(
  artist: string,
  title: string,
  viewer: Viewer | null,
  lookup: () => Promise<TrackWithArtist>
): Promise<TrackWithArtist> {
  const key = `${norm(artist)}\n${norm(title)}`;
  return orImport(viewer, lookup, "track", key, async () => {
    const fixed = correct(artist, "").artist || artist;
    const mb = await src.mbTrack(fixed, title);
    const sp = !mb ? await src.spTrack(fixed, title) : null;
    const found = mb ?? sp;
    if (!found) return null;
    const artistName = (await findArtist(fixed))?.name || found.artist || fixed;
    const artistId = await repo.addArtist(artistName);
    const id = await repo.addTrack(artistId, found.title, found.seconds);
    await repo.setTrack(id, { metaAt: now() });
    const albumId = await fileAlbum(artistId, artistName, mb?.album ?? null, sp?.album ?? null).catch((e) => {
      quiet("track album")(e);
      return null;
    });
    const t = await repo.trackRow(id);
    if (albumId && t && !t.albumId) await repo.attachTrack(id, albumId);
    fillArtistLater(artistId);
    if (norm(artistName) !== norm(artist) || norm(found.title) !== norm(title))
      await alias("track", key, [artistName, found.title]);
    return findTrack(artistName, found.title);
  });
}

const namesFor = (rows: { artistId: number }[]) => repo.artistNames([...new Set(rows.map((r) => r.artistId))]);

const COVER_TICK_MS = 20_000;
const COVER_BATCH = 5;
const COVER_BATCH_FAST = 8;
let coverBatch = COVER_BATCH;
let busy = false;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    await exclusive("metadata-covers", 5 * 60_000, async () => {
      const started = performance.now();
      const limit = coverBatch;
      coverBatch = COVER_BATCH;
      const rows = await repo.coverless(limit);
      const names = await namesFor(rows);
      await inParallel(
        3,
        rows.map((r) => async () => {
          const artist = names.get(r.artistId) ?? "";
          const spotify = albumOnSpotify(r.id, r.spAt, artist, r.title);
          const lastfm = albumOnLastfm(r.id, r.lfAt, artist, r.title);
          await findCover(r.id, r.mbid, spotify, lastfm, r).catch(quiet(`cover ${r.id}`));
        })
      );
      if (rows.length === limit && performance.now() - started < COVER_TICK_MS / 2) coverBatch = COVER_BATCH_FAST;
    });
  } catch (e) {
    quiet("cover loop")(e);
  } finally {
    busy = false;
  }
}

// Entries never looked up are filled only while our own copy of MusicBrainz answers: through musicbrainz.org's
// one-a-second limit they would crowd out the lookups visitors are waiting for.
let filling = false;
async function backfill() {
  if (filling) return;
  filling = true;
  try {
    await exclusive("metadata-backfill", 10 * 60_000, () =>
      src.inSpareTime(async () => {
        const until = Date.now() + 18_000;
        const due = now() - MONTH;
        if (src.mbLocal()) {
          await fillAllWanted(due);
          await fillUnlooked(until, due);
        }
        await spotifyBackfill(until);
      })
    );
  } catch (e) {
    quiet("backfill")(e);
  } finally {
    filling = false;
  }
}

// at most half the time, so the backlog of entries never looked up always moves too
const WANTED_FAILURES = "meta-wanted-failures";
const WANTED_ATTEMPTS = 5;
type WantedFailures = Record<string, { attempts: number; at: number }>;

// A claimed batch stays in flight until acknowledged, so a crash hands it to the next round instead of losing it.
export async function fillAllWanted(due: number) {
  const half = Date.now() + 9_000;
  const claimed = await setClaim(WANTED, 40);
  if (!claimed) return;
  const failures = (await getJson<WantedFailures>(WANTED_FAILURES)) ?? {};
  const entries = claimed.members.flatMap((key) => {
    const [kind, n] = key.split(":");
    const id = Number(n);
    if (!Number.isInteger(id) || id <= 0 || id > 2_147_483_647) return [];
    return [{ key, kind, id }];
  });
  const batch = await loadWantedRows(entries);
  const requeue: string[] = [];
  await inParallel(
    4,
    entries.map(({ key, kind, id }) => async () => {
      if (Date.now() > half || (failures[key]?.at ?? 0) > Date.now()) {
        requeue.push(key);
        return;
      }
      try {
        if (kind === "artist") await fillWantedArtist(id, due);
        const album = kind === "album" ? batch.albums.get(id) : undefined;
        if (album) await fillWantedAlbum(album, due, batch.names);
        const track = kind === "track" ? batch.tracks.get(id) : undefined;
        if (track) await fillWantedTrack(track, due, batch.names, batch.albums);
        delete failures[key];
      } catch (e) {
        quiet(`wanted ${key}`)(e);
        const attempts = (failures[key]?.attempts ?? 0) + 1;
        if (attempts >= WANTED_ATTEMPTS) {
          delete failures[key];
          return;
        }
        failures[key] = { attempts, at: Date.now() + 60_000 * 4 ** attempts };
        requeue.push(key);
      }
    })
  );
  const pending = Object.entries(failures).filter(([key]) => requeue.includes(key) || !claimed.members.includes(key));
  await setJson(WANTED_FAILURES, Object.fromEntries(pending), DAY);
  await setAdd(WANTED, requeue, 20_000);
  await setFinish(WANTED, claimed);
}

async function loadWantedRows(entries: { kind: string; id: number }[]) {
  const albumIds = entries.filter((r) => r.kind === "album").map((r) => r.id);
  const trackIds = entries.filter((r) => r.kind === "track").map((r) => r.id);
  const [albums, tracks] = await Promise.all([repo.albumRows(albumIds), repo.trackRows(trackIds)]);
  const extraIds = [...new Set(tracks.flatMap((t) => (t.albumId && !albumIds.includes(t.albumId) ? [t.albumId] : [])))];
  const extra = extraIds.length ? await repo.albumRows(extraIds) : [];
  const allAlbums = [...albums, ...extra];
  return {
    albums: new Map(allAlbums.map((r) => [r.id, r])),
    tracks: new Map(tracks.map((r) => [r.id, r])),
    names: await namesFor([...allAlbums, ...tracks]),
  };
}

// four at a time: most of each is waiting on a download
async function fillUnlooked(until: number, due: number) {
  const fill = { artist: fillArtist, album: fillAlbum, track: fillTrack };
  while (Date.now() < until) {
    const batch = await repo.unlookedBatch(8, 12, 12);
    if (!batch.length) break;
    const jobs = batch.map(({ kind, id, artist }) => async () => {
      if (await repo.claim(kind, id, due)) await fill[kind](id, artist ?? "").catch(quiet(`${kind} ${id}`));
    });
    await inParallel(4, jobs);
  }
}

async function inParallel(n: number, jobs: (() => Promise<void>)[]) {
  let next = 0;
  let failure: { reason: unknown } | undefined;
  const worker = async () => {
    while (!failure && next < jobs.length) {
      try {
        await jobs[next++]!();
      } catch (reason) {
        failure ??= { reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, worker));
  if (failure) throw failure.reason;
}

type AlbumRow = NonNullable<Awaited<ReturnType<typeof repo.albumRow>>>;
type TrackRow = NonNullable<Awaited<ReturnType<typeof repo.trackRow>>>;

async function wantedArtistName(id: number, names: Map<number, string>) {
  const cached = names.get(id);
  if (cached !== undefined) return cached;
  const name = (await repo.artistNames([id])).get(id) ?? "";
  names.set(id, name);
  return name;
}

async function fillWantedArtist(id: number, due: number) {
  if (await repo.claim("artist", id, due)) return fillArtist(id);
  const a = await repo.artistRow(id);
  if (a && !a.imageId && !a.spAt) await artistPhoto(a, a.mbid);
}

async function fillWantedAlbum(al: AlbumRow, due: number, names: Map<number, string>) {
  if (al.imageId) return;
  const { id } = al;
  const artist = await wantedArtistName(al.artistId, names);
  if (await repo.claim("album", id, due)) return fillAlbum(id, artist, undefined, al);
  if (al.spAt && al.lfAt) return;
  await findCover(
    id,
    null,
    albumOnSpotify(id, al.spAt, artist, al.title),
    albumOnLastfm(id, al.lfAt, artist, al.title),
    al
  );
}

async function fillWantedTrack(t: TrackRow, due: number, names: Map<number, string>, albums?: Map<number, AlbumRow>) {
  const artist = await wantedArtistName(t.artistId, names);
  if (await repo.claim("track", t.id, due)) return fillTrack(t.id, artist, t);
  if (t.albumId) {
    const album = albums?.get(t.albumId) ?? (await repo.albumRow(t.albumId));
    if (album) await fillWantedAlbum(album, due, names);
  } else if (!t.lfAt) await lastfmTrack(t, artist);
  else if (!t.spAt) await spotifyTrack(t, artist);
}

type UnplacedTrack = { id: number; artistId: number; title: string; duration: number; albumId: number | null };

async function lastfmTrack(t: UnplacedTrack & { lfAt: number | null }, artist: string) {
  const lf = await askLastfm("track", t.id, t.lfAt, () => src.lfTrack(artist, t.title));
  if (!lf) return;
  if (!t.duration && lf.seconds) await repo.setTrack(t.id, { duration: lf.seconds });
  if (!t.albumId && lf.album) await repo.attachTrack(t.id, await lastfmAlbum(t.artistId, artist, lf.album));
}

async function spotifyTrack(t: UnplacedTrack & { spAt: number | null }, artist: string) {
  const sp = await askSpotify("track", t.id, t.spAt, () => src.spTrack(artist, t.title));
  if (!sp) return;
  if (!t.duration && sp.seconds) await repo.setTrack(t.id, { duration: sp.seconds });
  if (t.albumId) return;
  const albumId = await fileAlbum(t.artistId, artist, null, sp.album);
  if (albumId) await repo.attachTrack(t.id, albumId);
}

/** Stops as soon as Spotify has no capacity to spare. */
async function spotifyBackfill(until: number) {
  const going = async () => Date.now() < until && !(await src.spotifyResting());
  const artists = await repo.spotifyDueArtists(10);
  await inParallel(
    3,
    artists.map((a) => async () => {
      if (!(await going())) return;
      await artistPhoto(a, a.mbid).catch(quiet(`artist ${a.id}`));
    })
  );
  if (!(await going())) return;
  const [albums, tracks] = await Promise.all([repo.spotifyDueAlbums(10), repo.spotifyDueTracks(10)]);
  const names = await namesFor([...albums, ...tracks]);
  const rows = await repo.trackRows(tracks.map((r) => r.id));
  const byId = new Map(rows.map((t) => [t.id, t]));
  await inParallel(3, [
    ...albums.map((r) => async () => {
      if (!(await going())) return;
      const spotify = albumOnSpotify(r.id, null, names.get(r.artistId) ?? "", r.title);
      await findCover(r.id, null, spotify, noLastfm, r).catch(quiet(`album ${r.id}`));
    }),
    ...tracks.map((r) => async () => {
      if (!(await going())) return;
      const t = byId.get(r.id);
      if (t) await spotifyTrack(t, names.get(r.artistId) ?? "").catch(quiet(`track ${r.id}`));
    }),
  ]);
}

// about 40 calls every 20 seconds, well within Last.fm's limit
let lfFilling = false;
async function lastfmBackfill() {
  if (lfFilling) return;
  lfFilling = true;
  try {
    await exclusive("metadata-lastfm", 5 * 60_000, async () => {
      if (await getJson<number>("meta-pause:lastfm")) return;
      const [albums, tracks] = await Promise.all([repo.lastfmDueAlbums(15), repo.lastfmDueTracks(25)]);
      const names = await namesFor([...albums, ...tracks]);
      const rows = await repo.trackRows(tracks.map((r) => r.id));
      const byId = new Map(rows.map((t) => [t.id, t]));
      await inParallel(4, [
        ...albums.map((r) => async () => {
          const lastfm = albumOnLastfm(r.id, null, names.get(r.artistId) ?? "", r.title);
          await findCover(r.id, null, noSpotify, lastfm, r).catch(quiet(`lastfm album ${r.id}`));
        }),
        ...tracks.map((r) => async () => {
          const t = byId.get(r.id);
          if (t) await lastfmTrack(t, names.get(r.artistId) ?? "").catch(quiet(`lastfm track ${r.id}`));
        }),
      ]);
    });
  } catch (e) {
    quiet("lastfm backfill")(e);
  } finally {
    lfFilling = false;
  }
}
const noSpotify = async () => null;

// fifty to a query every 20 seconds clears the backlog in an hour or two, so Spotify is only asked about the artists
// Wikidata has nothing for
let wdFilling = false;
const WIKIDATA_WRITES = 5;
async function wikidataBackfill() {
  if (wdFilling) return;
  wdFilling = true;
  try {
    await exclusive("metadata-wikidata", 5 * 60_000, async () => {
      const rows = await repo.wikidataDueArtists(50, now() - MONTH);
      if (!rows.length) return;
      const photos = await src.wikiPhotos(rows.map((r) => r.mbid!));
      const answered: number[] = [];
      for (let start = 0; start < rows.length; start += WIKIDATA_WRITES) {
        const batch = rows.slice(start, start + WIKIDATA_WRITES);
        const results = await Promise.allSettled(
          batch.map(async ({ id, mbid }) => {
            const photo = photos.get(mbid!);
            if (photo) await offerWikidataPhoto(id, photo.url);
            return id;
          })
        );
        for (const result of results) {
          if (result.status === "fulfilled") answered.push(result.value);
          else quiet("wikidata photo")(result.reason);
        }
      }
      await repo.wikidataAnswered(answered);
    });
  } catch (e) {
    quiet("wikidata backfill")(e);
  } finally {
    wdFilling = false;
  }
}

// One pass over artists filed before the catalogue copy was loaded.
const COPY_AFTER = "catalogue-copy-after";
const COPY_RETRY = "catalogue-copy-retry";
const COPY_RETRY_MAX = 500;
const COPY_RETRY_ATTEMPTS = 8;
type CopyRetry = Record<string, { attempts: number; at: number }>;

export async function catalogueCopyBackfill() {
  try {
    await exclusive(COPY_AFTER, 60_000, async () => {
      const after = (await getJson<number>(COPY_AFTER)) ?? 0;
      const retry = (await getJson<CopyRetry>(COPY_RETRY)) ?? {};
      const due = Object.entries(retry)
        .filter(([, r]) => r.at <= Date.now())
        .slice(0, 20)
        .map(([id]) => Number(id));
      const [page, again] = await Promise.all([
        repo.picturelessArtists(after, 100),
        due.length ? repo.picturelessArtistsById(due) : [],
      ]);
      for (const id of due) if (!again.some((a) => a.id === id)) delete retry[id];
      const rows = [...again, ...page.filter((a) => !retry[a.id])];
      if (!rows.length) return;
      const jobs = rows.map((a) => async () => {
        try {
          await fromCatalogueCopy(a, null);
          delete retry[a.id];
        } catch (e) {
          quiet(`catalogue copy artist ${a.id}`)(e);
          const attempts = (retry[a.id]?.attempts ?? 0) + 1;
          if (attempts >= COPY_RETRY_ATTEMPTS) delete retry[a.id];
          else retry[a.id] = { attempts, at: Date.now() + Math.min(DAY, 5 * 60_000 * 2 ** attempts) };
        }
        await Bun.sleep(0);
      });
      await inParallel(2, jobs);
      const kept = Object.entries(retry).slice(0, COPY_RETRY_MAX);
      await setJson(COPY_RETRY, Object.fromEntries(kept), 365 * DAY);
      // A failed artist waits in the retry list, so it never holds the page in front of the queue.
      if (page.length) await setJson(COPY_AFTER, page[page.length - 1]!.id, 365 * DAY);
    });
  } catch (e) {
    quiet("catalogue copy")(e);
  }
}

export function startMetadata() {
  // on globalThis so hot reload replaces the intervals instead of stacking
  const g = globalThis as {
    __spinMetadata?: ReturnType<typeof setInterval>;
    __spinCatalogueCopy?: ReturnType<typeof setInterval>;
  };
  clearInterval(g.__spinMetadata);
  clearInterval(g.__spinCatalogueCopy);
  g.__spinMetadata = setInterval(() => {
    src.inSpareTime(tick);
    backfill();
    lastfmBackfill();
    wikidataBackfill();
    singlesBackfill().catch(quiet("singles"));
  }, COVER_TICK_MS);
  g.__spinCatalogueCopy = setInterval(catalogueCopyBackfill, 75_000);
}
