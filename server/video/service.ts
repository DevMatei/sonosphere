import { isObject, norm, now } from "../util";
import * as repo from "./repo";

const TIMEOUT_MS = 8000;
const DAY = 86400;
// found videos can be taken down or swapped for better uploads, so they are looked up again after a while
const KEEP = 30 * DAY;

// Without YOUTUBE_API_KEY the public results page is scraped instead of using the search API.
async function findVideos(artist: string, track: string): Promise<string[]> {
  const query = `${artist} ${track}`;
  const key = process.env.YOUTUBE_API_KEY;
  if (key) {
    const url =
      "https://www.googleapis.com/youtube/v3/search?part=id&type=video&videoEmbeddable=true&maxResults=5" +
      `&q=${encodeURIComponent(query)}&key=${key}`;
    const r = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!r.ok) throw new Error(`YouTube API ${r.status}`);
    const data: unknown = await r.json();
    if (!isObject(data)) throw new Error("YouTube API sent no result");
    const items: unknown = data.items || [];
    if (!Array.isArray(items)) throw new Error("YouTube API sent no list");
    return items
      .map((i: unknown) => (isObject(i) && isObject(i.id) ? i.id.videoId : null))
      .filter((id): id is string => typeof id === "string" && id !== "");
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
  return [...new Set(ids)].slice(0, 6);
}

const keyOf = (artist: string, track: string) => `${norm(artist)}\u001f${norm(track)}`;

// Several ids, best first, because the player falls through any that refuse to be embedded. Found videos are
// cached for a month, an empty result for a day, and a failed lookup not at all.
export async function videosFor(artist: string, track: string, beforeFetch: () => Promise<void>): Promise<string[]> {
  const key = keyOf(artist, track);
  const hit = await repo.cached(key);
  if (hit?.videoId && now() - hit.fetchedAt < KEEP) return hit.videoId.split(",");
  if (hit && now() - hit.fetchedAt < DAY) return [];
  await beforeFetch();
  let ids: string[];
  try {
    ids = await findVideos(artist, track);
  } catch {
    return [];
  }
  if (await repo.remember(key, ids, hit ?? null)) return ids;
  const current = await repo.cached(key);
  return current?.videoId ? current.videoId.split(",") : [];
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
