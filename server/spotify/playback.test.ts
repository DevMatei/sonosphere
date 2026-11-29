import { expect, test } from "bun:test";
import { invalidatePlayback, isPlaybackCurrent, PlaybackCache, playbackGeneration } from "./playback";

const link = { userId: 7, spotifyId: "spotify-a", createdAt: 100, broken: null };

test("playback results are valid only for the current unbroken link generation", () => {
  expect(isPlaybackCurrent(link, { ...link })).toBe(true);
  expect(isPlaybackCurrent(link, { ...link, spotifyId: "spotify-b" })).toBe(false);
  expect(isPlaybackCurrent(link, { ...link, createdAt: 101 })).toBe(false);
  expect(isPlaybackCurrent(link, { ...link, broken: "revoked" })).toBe(false);
  expect(isPlaybackCurrent(link, null)).toBe(false);
});

test("the positions cache does not reuse another link generation", () => {
  const cache = new PlaybackCache();
  const first = cache.set(link.userId, playbackGeneration(link), Promise.resolve(null));
  const nextLink = { ...link, spotifyId: "spotify-b", createdAt: 101 };
  const next = cache.set(link.userId, playbackGeneration(nextLink), Promise.resolve(null));

  expect(cache.get(link.userId, playbackGeneration(link))).toBeUndefined();
  expect(cache.get(link.userId, playbackGeneration(nextLink))).toBe(next);
  expect(cache.isCurrent(link.userId, first)).toBe(false);
  expect(cache.isCurrent(link.userId, next)).toBe(true);
});

test("playback invalidation clears the positions cache and mirrored key", async () => {
  const cache = new PlaybackCache();
  cache.set(link.userId, playbackGeneration(link), Promise.resolve(null));
  const values = new Map<string, number>([["spotify-playing:7", 42]]);
  const taken: string[] = [];

  const cleared: [number, number][] = [];
  await invalidatePlayback(
    link.userId,
    cache,
    async (key) => {
      taken.push(key);
      const value = values.get(key) ?? null;
      values.delete(key);
      return value;
    },
    async (userId, trackId) => {
      cleared.push([userId, trackId]);
    }
  );

  expect(cache.get(link.userId, playbackGeneration(link))).toBeUndefined();
  expect(taken).toEqual(["spotify-playing:7"]);
  expect(values.has("spotify-playing:7")).toBe(false);
  expect(cleared).toEqual([[7, 42]]);
});
