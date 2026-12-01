import type { TrackLinks, TrackLinksLookup } from "../../shared/catalog";
import { logger } from "../../shared/log";
import { fail } from "../http";
import { getJson, setJson } from "../kv";
import { digest, norm } from "../util";

const log = logger("track-links");
const HOUR = 3600_000;
const DAY = 24 * HOUR;

type Song = { artist: string; title: string; album?: string | null; duration: number };
type Candidate = { trackId: number; collectionId: number; album: string | null; duration: number | null };
type SearchResults = { candidates: Candidate[]; searchedAt: number };

const songTitle = (title: string) => norm(title).replace(/\s+[([]feat\. .+[)\]]$/, "");
const searchKey = (artist: string, title: string) => `track-links:${digest(JSON.stringify([artist, title]))}`;

const remoteJson = (url: string) =>
  fetch(url, {
    headers: { Accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(4500),
  }).catch(() => fail(502, "songLinksTemporarilyUnavailable"));

async function searchTracks(artist: string, title: string, key: string): Promise<Candidate[]> {
  const query = new URLSearchParams({
    term: `${title} ${artist}`.slice(0, 300),
    entity: "song",
    country: "US",
    explicit: "Yes",
    limit: "50",
  });
  const response = await remoteJson(`https://itunes.apple.com/search?${query}`);
  if (!response.ok) fail(502, "songLinksTemporarilyUnavailable");

  const body = (await response.json().catch(() => fail(502, "songLinksTemporarilyUnavailable"))) as {
    results?: {
      kind?: string;
      trackName?: string;
      artistName?: string;
      collectionName?: string;
      trackTimeMillis?: number;
      trackId?: number;
      collectionId?: number;
    }[];
  };
  const candidates: Candidate[] = [];
  for (const track of Array.isArray(body?.results) ? body.results : []) {
    if (
      track?.kind !== "song" ||
      typeof track.trackName !== "string" ||
      songTitle(track.trackName) !== title ||
      typeof track.artistName !== "string" ||
      norm(track.artistName) !== artist ||
      typeof track.trackId !== "number" ||
      !Number.isSafeInteger(track.trackId) ||
      typeof track.collectionId !== "number" ||
      !Number.isSafeInteger(track.collectionId)
    )
      continue;

    const time = track.trackTimeMillis;
    if (time != null && (!Number.isFinite(time) || time < 0)) continue;
    candidates.push({
      trackId: track.trackId,
      collectionId: track.collectionId,
      album: typeof track.collectionName === "string" ? norm(track.collectionName) : null,
      duration: time ? time / 1000 : null,
    });
  }
  const cached: SearchResults = { candidates, searchedAt: Date.now() };
  await setJson(key, cached, candidates.length ? 90 * DAY : DAY);
  return candidates;
}

function bestTrack(song: Song, candidates: Candidate[]): Candidate | undefined {
  const album = song.album ? norm(song.album) : undefined;
  const sameAlbum = (candidate: Candidate) => Number(!!album && candidate.album === album);
  const distance = (candidate: Candidate) =>
    song.duration > 0 && candidate.duration !== null ? Math.abs(candidate.duration - song.duration) : 0;
  return candidates
    .filter((candidate) => distance(candidate) <= 10)
    .sort((a, b) => sameAlbum(b) - sameAlbum(a) || distance(a) - distance(b))[0];
}

const appleMusicUrl = (best: Candidate) => `https://music.apple.com/us/album/${best.collectionId}?i=${best.trackId}`;

async function loadTrackLinks(best: Candidate, key: string): Promise<TrackLinks> {
  const links: TrackLinks = {
    appleMusic: appleMusicUrl(best),
  };
  const resolved = await fetch(`https://link.binimum.org/api/v1/resolve/apple_music/${best.trackId}`, {
    headers: { Accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(4500),
  }).catch(() => null);
  if (!resolved || (!resolved.ok && resolved.status !== 404 && resolved.status !== 422)) {
    await setJson(key, links, HOUR);
    return links;
  }
  if (resolved.ok) {
    const mapping = (await resolved.json().catch(() => null)) as {
      spotify?: unknown;
      tidal?: unknown;
      youtube?: unknown;
    } | null;
    if (typeof mapping?.spotify === "string" && /^[a-zA-Z0-9]{22}$/.test(mapping.spotify))
      links.spotify = `https://open.spotify.com/track/${mapping.spotify}`;
    if (typeof mapping?.tidal === "string" && /^\d+$/.test(mapping.tidal))
      links.tidal = `https://tidal.com/track/${mapping.tidal}`;
    if (typeof mapping?.youtube === "string" && /^[a-zA-Z0-9_-]{11}$/.test(mapping.youtube))
      links.youtube = `https://www.youtube.com/watch?v=${mapping.youtube}`;
  }

  await setJson(key, links, 90 * DAY);
  return links;
}

const inFlight = new Map<string, Promise<unknown>>();

function once<T>(key: string, load: () => Promise<T>): Promise<T> {
  const running = inFlight.get(key);
  if (running) return running as Promise<T>;
  const job = load().finally(() => inFlight.delete(key));
  inFlight.set(key, job);
  return job;
}

const warn = (error: unknown) => log.warn("Track link lookup failed", { error: String(error) });

async function linksForTrack(best: Candidate | undefined, refresh: boolean): Promise<TrackLinksLookup> {
  if (!best) return {};
  const key = `track-links:apple:${best.collectionId}:${best.trackId}`;
  if (!refresh) {
    const cached = await getJson<TrackLinks>(key);
    if (cached) return cached;
  }
  const job = once(key, () => loadTrackLinks(best, key));
  if (refresh) return job;
  void job.catch(warn);
  return { appleMusic: appleMusicUrl(best), pending: true };
}

export async function refreshTrackLinks(song: Song): Promise<TrackLinks> {
  const artist = norm(song.artist);
  const title = songTitle(song.title);
  const key = searchKey(artist, title);
  const candidates = await once(key, () => searchTracks(artist, title, key));
  return linksForTrack(bestTrack(song, candidates), true);
}

export async function resolveTrackLinks(song: Song): Promise<TrackLinksLookup> {
  const artist = norm(song.artist);
  const title = songTitle(song.title);
  const key = searchKey(artist, title);
  const cached = await getJson<SearchResults>(key);
  if (cached) {
    const best = bestTrack(song, cached.candidates);
    if (best) return linksForTrack(best, false);
    // A cached hit for another recording should only suppress a miss for one day.
    if (Date.now() - cached.searchedAt < DAY) return {};
  }

  void once(key, () => searchTracks(artist, title, key))
    .then((found) => linksForTrack(bestTrack(song, found), false))
    .catch(warn);
  return { pending: true };
}
