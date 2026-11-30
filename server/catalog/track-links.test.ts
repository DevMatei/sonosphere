import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { digest, norm } from "../util";

class TestHttpError extends Error {
  constructor(
    readonly status: number,
    readonly key: string
  ) {
    super(key);
  }
}

type Reply = { status?: number; body?: unknown; invalidJson?: boolean };

const HOUR = 3600_000;
const DAY = 24 * HOUR;

const state = {
  cache: new Map<string, unknown>(),
  sets: [] as { key: string; value: unknown; ttl: number }[],
  fetches: [] as string[],
  search: { body: { results: [] } } as Reply,
  searchThrows: false,
  resolve: { body: {} } as Reply,
  resolveThrows: false,
};

mock.module("../http", () => ({
  fail: (status: number, key: string): never => {
    throw new TestHttpError(status, key);
  },
}));
mock.module("../../shared/log", () => ({
  logger: () => ({ debug() {}, info() {}, warn() {}, error() {} }),
}));
mock.module("../kv", () => ({
  getJson: async (key: string) => state.cache.get(key) ?? null,
  setJson: async (key: string, value: unknown, ttl: number) => {
    state.sets.push({ key, value, ttl });
    state.cache.set(key, value);
  },
}));

const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL) => {
  const url = String(input);
  state.fetches.push(url);
  if (url.startsWith("https://itunes.apple.com/search")) {
    if (state.searchThrows) throw new Error("offline");
    const { status = 200, body, invalidJson } = state.search;
    return invalidJson ? new Response("not json", { status }) : Response.json(body, { status });
  }
  if (url.startsWith("https://link.binimum.org/")) {
    if (state.resolveThrows) throw new Error("offline");
    const { status = 200, body, invalidJson } = state.resolve;
    return invalidJson ? new Response("not json", { status }) : Response.json(body, { status });
  }
  throw new Error(`unexpected fetch: ${url}`);
}) as typeof fetch);

const { refreshTrackLinks, resolveTrackLinks } = await import("./track-links");

const song = { artist: "Artist", title: "Song", album: "Album", duration: 200 };
const linkKey = (s: typeof song) =>
  `track-links:${digest(
    JSON.stringify([
      norm(s.artist),
      norm(s.title).replace(/\s+[([]feat\. .+[)\]]$/, ""),
      s.album ? norm(s.album) : null,
      s.duration,
    ])
  )}`;
const result = (overrides: Record<string, unknown> = {}) => ({
  kind: "song",
  trackName: "Song",
  artistName: "Artist",
  collectionName: "Album",
  trackTimeMillis: 200_000,
  trackId: 123,
  collectionId: 456,
  ...overrides,
});

const failure = async (job: Promise<unknown>) => {
  let caught: unknown;
  try {
    await job;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(TestHttpError);
  return caught as TestHttpError;
};

beforeEach(() => {
  state.cache.clear();
  state.sets = [];
  state.fetches = [];
  state.search = { body: { results: [] } };
  state.searchThrows = false;
  state.resolve = { body: {} };
  state.resolveThrows = false;
  fetchSpy.mockClear();
});

afterAll(() => {
  fetchSpy.mockRestore();
});

test("a cached answer is returned without asking either service", async () => {
  const cached = { appleMusic: "https://music.apple.com/us/album/1?i=2", spotify: "https://open.spotify.com/track/x" };
  state.cache.set(linkKey(song), cached);

  expect(await resolveTrackLinks(song)).toEqual(cached);
  expect(state.fetches).toEqual([]);
  expect(state.sets).toEqual([]);
});

test("a cached empty answer is not looked up again", async () => {
  state.cache.set(linkKey(song), {});

  expect(await resolveTrackLinks(song)).toEqual({});
  expect(state.fetches).toEqual([]);
});

test("a cold cache answers immediately and resolves the links in the background", async () => {
  state.search = { body: { results: [result()] } };
  state.resolve = { body: { spotify: "a".repeat(22) } };
  const links = {
    appleMusic: "https://music.apple.com/us/album/456?i=123",
    spotify: `https://open.spotify.com/track/${"a".repeat(22)}`,
  };

  expect(await resolveTrackLinks(song)).toEqual({});
  expect(state.fetches).toHaveLength(1);

  for (let i = 0; i < 200 && !state.cache.has(linkKey(song)); i++) await Bun.sleep(1);
  expect(state.sets).toEqual([{ key: linkKey(song), value: links, ttl: 90 * DAY }]);
  expect(await resolveTrackLinks(song)).toEqual(links);
  expect(state.fetches).toHaveLength(2);
});

test("a cold cache keeps one background lookup for concurrent requests", async () => {
  state.search = { body: { results: [] } };

  expect(await Promise.all([resolveTrackLinks(song), resolveTrackLinks(song)])).toEqual([{}, {}]);
  expect(state.fetches).toHaveLength(1);

  for (let i = 0; i < 200 && !state.cache.has(linkKey(song)); i++) await Bun.sleep(1);
  expect(state.cache.has(linkKey(song))).toBe(true);
});

test("casing, spacing and featured credits share a normalized cache key", async () => {
  const cached = { appleMusic: "https://music.apple.com/us/album/1?i=2" };
  state.cache.set(linkKey(song), cached);

  expect(await resolveTrackLinks({ ...song, artist: "  ARTIST ", album: "ALBUM", title: "song" })).toEqual(cached);
  expect(await resolveTrackLinks({ ...song, title: "Song (feat. Someone Else)" })).toEqual(cached);
  expect(state.fetches).toEqual([]);
});

test("cache keys are short digests rather than raw spellings", async () => {
  state.search = { body: { results: [] } };

  await refreshTrackLinks({ ...song, artist: "A".repeat(200), title: "T".repeat(299) });

  const key = state.sets[0]!.key;
  expect(key.startsWith("track-links:")).toBe(true);
  expect(key.length).toBeLessThan(80);
  expect(key).not.toContain("aaaa");
  expect(key).not.toContain("tttt");
});

test("a match returns the Apple link and every validated platform link", async () => {
  state.search = { body: { results: [result()] } };
  state.resolve = {
    body: { spotify: "a".repeat(22), tidal: "12345", youtube: "b".repeat(11) },
  };

  expect(await refreshTrackLinks(song)).toEqual({
    appleMusic: "https://music.apple.com/us/album/456?i=123",
    spotify: `https://open.spotify.com/track/${"a".repeat(22)}`,
    tidal: "https://tidal.com/track/12345",
    youtube: `https://www.youtube.com/watch?v=${"b".repeat(11)}`,
  });

  const search = new URL(state.fetches[0]!);
  expect(search.origin).toBe("https://itunes.apple.com");
  expect(search.searchParams.get("term")).toBe("Song Artist");
  expect(search.searchParams.get("entity")).toBe("song");
  expect(search.searchParams.get("country")).toBe("US");
  expect(search.searchParams.get("limit")).toBe("50");
  expect(state.fetches[1]).toBe("https://link.binimum.org/api/v1/resolve/apple_music/123");
  expect(state.sets).toEqual([
    {
      key: linkKey(song),
      value: {
        appleMusic: "https://music.apple.com/us/album/456?i=123",
        spotify: `https://open.spotify.com/track/${"a".repeat(22)}`,
        tidal: "https://tidal.com/track/12345",
        youtube: `https://www.youtube.com/watch?v=${"b".repeat(11)}`,
      },
      ttl: 90 * DAY,
    },
  ]);
});

test("the term is capped at three hundred characters", async () => {
  const long = { ...song, title: "T".repeat(299) };
  state.search = { body: { results: [] } };

  await refreshTrackLinks(long);

  expect(new URL(state.fetches[0]!).searchParams.get("term")).toHaveLength(300);
});

test("no match is remembered for a day", async () => {
  state.search = { body: { results: [] } };

  expect(await refreshTrackLinks(song)).toEqual({});
  expect(state.sets).toEqual([{ key: linkKey(song), value: {}, ttl: DAY }]);
  expect(state.fetches).toHaveLength(1);
});

test("tracks of another kind, artist or title are ignored", async () => {
  state.search = {
    body: {
      results: [
        result({ kind: "music-video" }),
        result({ artistName: "Other" }),
        result({ trackName: "Other" }),
        result({ trackId: "123" }),
        result({ collectionId: 1.5 }),
        result({ trackName: 5 }),
      ],
    },
  };

  expect(await refreshTrackLinks(song)).toEqual({});
});

test("a duration more than ten seconds away is not the same recording", async () => {
  state.search = { body: { results: [result({ trackTimeMillis: 211_000 })] } };
  expect(await refreshTrackLinks(song)).toEqual({});

  state.cache.clear();
  state.sets = [];
  state.search = { body: { results: [result({ trackTimeMillis: 210_000 })] } };
  expect(await refreshTrackLinks(song)).toEqual({
    appleMusic: "https://music.apple.com/us/album/456?i=123",
  });
});

test("the album match wins over a closer duration", async () => {
  state.search = {
    body: {
      results: [
        result({ collectionName: "Other Album", trackTimeMillis: 200_000, trackId: 1, collectionId: 10 }),
        result({ collectionName: "Album", trackTimeMillis: 205_000, trackId: 2, collectionId: 20 }),
      ],
    },
  };

  expect(await refreshTrackLinks(song)).toEqual({
    appleMusic: "https://music.apple.com/us/album/20?i=2",
  });
});

test("without a known album the closest duration wins", async () => {
  state.search = {
    body: {
      results: [
        result({ collectionName: "A", trackTimeMillis: 206_000, trackId: 1, collectionId: 10 }),
        result({ collectionName: "B", trackTimeMillis: 202_000, trackId: 2, collectionId: 20 }),
      ],
    },
  };

  expect(await refreshTrackLinks({ ...song, album: undefined })).toEqual({
    appleMusic: "https://music.apple.com/us/album/20?i=2",
  });
});

test("a featured artist in brackets is not part of the title", async () => {
  state.search = { body: { results: [result({ trackName: "Song (feat. Someone Else)" })] } };

  expect(await refreshTrackLinks({ ...song, title: "Song (feat. Original)" })).toEqual({
    appleMusic: "https://music.apple.com/us/album/456?i=123",
  });
});

test("a missing search result body counts as no match", async () => {
  state.search = { body: {} };
  expect(await refreshTrackLinks(song)).toEqual({});
});

test("a failed Apple search is reported as temporarily unavailable", async () => {
  state.search = { status: 503, body: {} };

  const error = await failure(refreshTrackLinks(song));
  expect(error).toMatchObject({ status: 502, key: "songLinksTemporarilyUnavailable" });
  expect(state.sets).toEqual([]);
});

test("an unreadable Apple response is reported as temporarily unavailable", async () => {
  state.search = { invalidJson: true };

  const error = await failure(refreshTrackLinks(song));
  expect(error).toMatchObject({ status: 502, key: "songLinksTemporarilyUnavailable" });
});

test("a network failure asking Apple is reported as temporarily unavailable", async () => {
  state.searchThrows = true;

  const error = await failure(refreshTrackLinks(song));
  expect(error).toMatchObject({ status: 502, key: "songLinksTemporarilyUnavailable" });
});

test("a resolution service failure keeps the Apple link for an hour", async () => {
  state.search = { body: { results: [result()] } };
  state.resolve = { status: 500, body: {} };

  const links = { appleMusic: "https://music.apple.com/us/album/456?i=123" };
  expect(await refreshTrackLinks(song)).toEqual(links);
  expect(state.sets).toEqual([{ key: linkKey(song), value: links, ttl: HOUR }]);
});

test("a resolution service that does not know the track caches the Apple link for longer", async () => {
  state.search = { body: { results: [result()] } };
  state.resolve = { status: 404, body: {} };

  const links = { appleMusic: "https://music.apple.com/us/album/456?i=123" };
  expect(await refreshTrackLinks(song)).toEqual(links);
  expect(state.sets).toEqual([{ key: linkKey(song), value: links, ttl: 90 * DAY }]);
});

test("a network failure asking the resolver keeps the Apple link for an hour", async () => {
  state.search = { body: { results: [result()] } };
  state.resolveThrows = true;

  expect(await refreshTrackLinks(song)).toEqual({
    appleMusic: "https://music.apple.com/us/album/456?i=123",
  });
  expect(state.sets[0]!.ttl).toBe(HOUR);
});

test("malformed platform ids are left out", async () => {
  state.search = { body: { results: [result()] } };
  state.resolve = {
    body: { spotify: "too-short", tidal: "12a", youtube: "too-long-id!" },
  };

  expect(await refreshTrackLinks(song)).toEqual({
    appleMusic: "https://music.apple.com/us/album/456?i=123",
  });
  expect(state.sets[0]!.ttl).toBe(90 * DAY);
});

test("an unreadable resolver body keeps the Apple link", async () => {
  state.search = { body: { results: [result()] } };
  state.resolve = { invalidJson: true };

  expect(await refreshTrackLinks(song)).toEqual({
    appleMusic: "https://music.apple.com/us/album/456?i=123",
  });
});
