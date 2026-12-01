import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { now } from "../util";
import type { CachedLookup } from "./repo";

const cache = new Map<string, CachedLookup>();
const cacheKey = "artist\u001ftrack";
const videoId = "abcdefghijk";
const fetchVideo = mock(async (_url: URL | RequestInfo) => new Response(null, { status: 503 }));
const charge = mock(async () => {});
const originalFetch = globalThis.fetch;
const originalKey = process.env.YOUTUBE_API_KEY;

mock.module("./repo", () => ({
  cached: async (key: string) => cache.get(key) ?? null,
  remember: async (key: string, ids: string[]) => {
    cache.set(key, { videoId: ids.join(",") || null, fetchedAt: now() });
    return true;
  },
}));

const { videosFor } = await import("./service");

beforeEach(() => {
  delete process.env.YOUTUBE_API_KEY;
  cache.clear();
  fetchVideo.mockClear();
  charge.mockClear();
  globalThis.fetch = Object.assign(fetchVideo, { preconnect: originalFetch.preconnect });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalKey === undefined) delete process.env.YOUTUBE_API_KEY;
  else process.env.YOUTUBE_API_KEY = originalKey;
});

test("scraping warms the cache without blocking or duplicating a cold playback request", async () => {
  const response = Promise.withResolvers<Response>();
  fetchVideo.mockReturnValueOnce(response.promise);
  expect(await videosFor("Artist", "Track", "cache", charge)).toEqual({ videoIds: [] });
  expect(await videosFor("Artist", "Track", "prefetch", charge)).toEqual({ videoIds: [], pending: true });

  try {
    expect(await videosFor("Artist", "Track", "play", charge)).toEqual({ videoIds: [], pending: true });
    expect(await videosFor("Artist", "Track", "cache", charge)).toEqual({ videoIds: [], pending: true });
    expect(fetchVideo).toHaveBeenCalledTimes(1);
    expect(charge).toHaveBeenCalledTimes(1);
  } finally {
    response.resolve(new Response(`"videoRenderer":{"videoId":"${videoId}"}`));
    await Bun.sleep(0);
  }

  expect(await videosFor("Artist", "Track", "cache", charge)).toEqual({ videoIds: [videoId] });
});

test("cached scraped matches and empty results outlive the old cache windows", async () => {
  cache.set(cacheKey, { videoId, fetchedAt: now() - 31 * 86400 });
  expect(await videosFor("Artist", "Track", "play", charge)).toEqual({ videoIds: [videoId] });
  cache.set(cacheKey, { videoId: null, fetchedAt: now() - 2 * 86400 });
  expect(await videosFor("Artist", "Track", "play", charge)).toEqual({ videoIds: [] });
  expect(fetchVideo).not.toHaveBeenCalled();
});

test("a configured key uses the Data API for playback and skips scrape prefetch", async () => {
  process.env.YOUTUBE_API_KEY = "test-key";
  cache.set(cacheKey, { videoId: "old-video11", fetchedAt: now() - 31 * 86400 });
  const response = Promise.withResolvers<Response>();
  fetchVideo.mockReturnValueOnce(response.promise);
  expect(await videosFor("Artist", "Track", "prefetch", charge)).toEqual({ videoIds: [] });
  const first = videosFor("Artist", "Track", "play", charge);
  const second = videosFor(" artist ", "TRACK", "play", charge);
  response.resolve(Response.json({ items: [{ id: { videoId } }] }));
  expect(await Promise.all([first, second])).toEqual([{ videoIds: [videoId] }, { videoIds: [videoId] }]);
  expect(fetchVideo).toHaveBeenCalledTimes(1);
  expect(charge).toHaveBeenCalledTimes(1);
  expect(new URL(String(fetchVideo.mock.calls[0]![0])).hostname).toBe("www.googleapis.com");
});

test("a failed scrape is not cached as an empty result or retried by a cache read", async () => {
  fetchVideo.mockResolvedValueOnce(new Response("<html>Unavailable</html>"));
  expect(await videosFor("Artist", "Track", "play", charge)).toEqual({ videoIds: [], pending: true });
  await Bun.sleep(0);
  expect(await videosFor("Artist", "Track", "cache", charge)).toEqual({ videoIds: [] });
  expect(cache.has(cacheKey)).toBe(false);
  expect(fetchVideo).toHaveBeenCalledTimes(1);
});
