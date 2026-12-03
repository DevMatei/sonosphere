import { beforeEach, expect, mock, setSystemTime, test } from "bun:test";
import type { Feedback } from "../recommend/service";

// 2033-05-18T03:33:20Z
const NOW = 2_000_000_000;

class Busy extends Error {}

const state = {
  releases: [] as { args: unknown[]; rows: unknown[] }[],
  due: [] as { id: number; mbid: string }[],
  dueArgs: [] as unknown[],
  marked: [] as number[],
  added: [] as number[],
  discography: new Map<string, Error | unknown[]>(),
  local: true,
  announceArgs: [] as unknown[],
  stored: [] as unknown[],
  published: [] as unknown[],
};

mock.module("./repo", () => ({
  releasesFor: async (...args: unknown[]) => state.releases.shift()?.rows ?? [],
  dueArtists: async (...args: unknown[]) => {
    state.dueArgs = args;
    return state.due;
  },
  markDiscography: async (id: number) => {
    state.marked.push(id);
  },
  announce: async (...args: unknown[]) => {
    state.announceArgs = args;
    return state.stored;
  },
}));
mock.module("../metadata/repo", () => ({
  addDiscography: async (id: number, list: unknown[]) => {
    state.added.push(id);
    return list.length;
  },
}));
mock.module("../metadata/sources", () => ({
  Busy,
  mbLocal: () => state.local,
  mbDiscography: async (mbid: string) => {
    const r = state.discography.get(mbid) ?? [];
    if (r instanceof Error) throw r;
    return r;
  },
}));
mock.module("../notifications/repo", () => ({
  publishNotice: (n: unknown) => state.published.push(n),
}));

const { announceReleases, isoDay, newReleases, refreshDiscographies } = await import("./service");

const feedback = (gone: number[] = [], albums: number[] = []) =>
  ({ stamp: "a", tracks: new Set(), albums: new Set(albums), gone: new Set(gone), weight: new Map() }) as Feedback;

const release = (id: number, artistId: number) => ({
  id,
  artistId,
  title: `Album ${id}`,
  artist: `Artist ${artistId}`,
  image: null,
  releaseDate: "2033-05-01",
  releaseType: "album",
});

beforeEach(() => {
  setSystemTime(new Date(NOW * 1000));
  state.releases = [];
  state.due = [];
  state.dueArgs = [];
  state.marked = [];
  state.added = [];
  state.discography = new Map();
  state.local = true;
  state.announceArgs = [];
  state.stored = [];
  state.published = [];
  console.error = () => {};
});

test("isoDay gives the UTC calendar day", () => {
  expect(isoDay(NOW)).toBe("2033-05-18");
  expect(isoDay(0)).toBe("1970-01-01");
});

test("newReleases leaves out dismissed artists and albums and drops the artist id", async () => {
  state.releases = [
    { args: [], rows: [release(1, 10), release(2, 20), release(3, 30)] },
    { args: [], rows: [] },
  ];
  const out = await newReleases(7, feedback([20], [3]));
  expect(out.recent).toEqual([
    { id: 1, title: "Album 1", artist: "Artist 10", image: null, releaseDate: "2033-05-01", releaseType: "album" },
  ]);
  expect(out.upcoming).toEqual([]);
});

test("refreshDiscographies stores each discography and marks the artist", async () => {
  state.due = [
    { id: 1, mbid: "a" },
    { id: 2, mbid: "b" },
  ];
  state.discography.set("a", [{}, {}]);
  expect(await refreshDiscographies()).toBe(2);
  expect(state.added).toEqual([1, 2]);
  expect(state.marked).toEqual([1, 2]);
  expect(state.dueArgs).toEqual([NOW - 7 * 86400, NOW - 30 * 86400, 300]);
});

test("refreshDiscographies takes a smaller batch without a local MusicBrainz copy", async () => {
  state.local = false;
  await refreshDiscographies();
  expect(state.dueArgs[2]).toBe(30);
});

test("refreshDiscographies stops at a rate limit and leaves the rest due", async () => {
  state.due = [
    { id: 1, mbid: "a" },
    { id: 2, mbid: "b" },
    { id: 3, mbid: "c" },
  ];
  state.discography.set("b", new Busy("musicbrainz"));
  await refreshDiscographies();
  expect(state.marked).toEqual([1]);
});

test("refreshDiscographies skips an artist that fails for good and goes on", async () => {
  state.due = [
    { id: 1, mbid: "a" },
    { id: 2, mbid: "b" },
  ];
  state.discography.set("a", new Error("bad data"));
  await refreshDiscographies();
  expect(state.added).toEqual([2]);
  expect(state.marked).toEqual([1, 2]);
});

test("announceReleases covers the last two weeks and delivers each notice", async () => {
  state.stored = [{ id: 1 }, { id: 2 }];
  expect(await announceReleases()).toBe(2);
  expect(state.announceArgs).toEqual(["2033-05-04", "2033-05-18", NOW, 500]);
  expect(state.published).toEqual([{ id: 1 }, { id: 2 }]);
});
