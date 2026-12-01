import type { VideoLookup, VideoLookupMode } from "../../shared/video";
import { isObject, norm, now } from "../util";
import * as repo from "./repo";

const TIMEOUT_MS = 8000;
const DAY = 86400;
const KEEP_API = 30 * DAY;
const KEEP_SCRAPED = 90 * DAY;
const KEEP_EMPTY = 7 * DAY;
const MAX_PREFETCHES = 8;
const empty: VideoLookup = { videoIds: [] };
const pending: VideoLookup = { videoIds: [], pending: true };
const g = globalThis as { __spinVideoPrefetches?: Set<string> };
const prefetches = (g.__spinVideoPrefetches ??= new Set());
const apiLookups = new Map<string, Promise<VideoLookup>>();

async function findVideos(query: string, key: string | undefined): Promise<string[]> {
  if (key) {
    const url =
      "https://www.googleapis.com/youtube/v3/search?part=id&type=video&videoEmbeddable=true&maxResults=5" +
      `&q=${encodeURIComponent(query)}&key=${encodeURIComponent(key)}`;
    const r = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!r.ok) throw new Error(`YouTube API ${r.status}`);
    const data: unknown = await r.json();
    if (!isObject(data)) throw new Error("YouTube API sent no result");
    const items: unknown = data.items;
    if (!Array.isArray(items)) throw new Error("YouTube API sent no list");
    return items
      .map((i: unknown) => (isObject(i) && isObject(i.id) ? i.id.videoId : null))
      .filter((id): id is string => typeof id === "string" && /^[\w-]{11}$/.test(id));
  }
  const r = await fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`, {
    headers: { "User-Agent": "Mozilla/5.0", "Accept-Language": "en", Cookie: "SOCS=CAI; CONSENT=YES+1" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!r.ok) throw new Error(`YouTube ${r.status}`);
  const ids: string[] = [];
  const html = await r.text();
  for (const m of html.matchAll(/"videoRenderer":\{"videoId":"([\w-]{11})"/g)) {
    if (m[1]) ids.push(m[1]);
  }
  if (!ids.length && !html.includes('"twoColumnSearchResultsRenderer"'))
    throw new Error("YouTube sent no results page");
  return [...new Set(ids)].slice(0, 6);
}

const keyOf = (artist: string, track: string) => `${norm(artist)}\u001f${norm(track)}`;

export function videosFor(
  artist: string,
  track: string,
  mode: VideoLookupMode,
  beforeFetch: () => Promise<void>
): Promise<VideoLookup> {
  const apiKey = process.env.YOUTUBE_API_KEY;
  const key = keyOf(artist, track);
  if (!apiKey || mode !== "play") return lookupVideos(artist, track, mode, beforeFetch, key, apiKey);
  const running = apiLookups.get(key);
  if (running) return running;
  const job = lookupVideos(artist, track, mode, beforeFetch, key, apiKey).finally(() => apiLookups.delete(key));
  apiLookups.set(key, job);
  return job;
}

async function lookupVideos(
  artist: string,
  track: string,
  mode: VideoLookupMode,
  beforeFetch: () => Promise<void>,
  key: string,
  apiKey: string | undefined
): Promise<VideoLookup> {
  if (mode === "prefetch" && apiKey) return empty;
  const wasPending = prefetches.has(key);
  const hit = await repo.cached(key);
  const keep = hit?.videoId ? (apiKey ? KEEP_API : KEEP_SCRAPED) : KEEP_EMPTY;
  if (hit && now() - hit.fetchedAt < keep) return { videoIds: hit.videoId?.split(",") ?? [] };
  if (wasPending || prefetches.has(key)) return pending;
  if (mode === "cache") return empty;

  const refresh = async (): Promise<VideoLookup> => {
    await beforeFetch();
    let ids: string[];
    try {
      ids = await findVideos(`${artist} ${track}`, apiKey);
    } catch {
      return empty;
    }
    if (await repo.remember(key, ids, hit)) return { videoIds: ids };
    const current = await repo.cached(key);
    return { videoIds: current?.videoId?.split(",") ?? [] };
  };
  if (apiKey) return refresh();
  if (prefetches.size >= MAX_PREFETCHES) return empty;
  prefetches.add(key);
  void refresh()
    .catch(() => {})
    .finally(() => prefetches.delete(key));
  return pending;
}

/** Drops videos a player found removed, private or not embeddable; once none are left the next lookup searches again. */
export async function refused(artist: string, track: string, ids: string[]): Promise<void> {
  const key = keyOf(artist, track);
  const hit = await repo.cached(key);
  if (!hit?.videoId) return;
  const known = hit.videoId.split(",");
  const left = known.filter((id) => !ids.includes(id));
  if (left.length === known.length) return;
  if (left.length) await repo.replace(key, left, hit);
  else await repo.forget(key, hit);
}
