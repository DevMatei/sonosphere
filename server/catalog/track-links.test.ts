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
  resolveGate: undefined as Promise<void> | undefined,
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
    await state.resolveGate;
    if (state.resolveThrows) throw new Error("offline");
    const { status = 200, body, invalidJson } = state.resolve;
    return invalidJson ? new Response("not json", { status }) : Response.json(body, { status });
  }
  throw new Error(`unexpected fetch: ${url}`);
}) as typeof fetch);

const { refreshTrackLinks, resolveTrackLinks } = await import("./track-links");

const song = { artist: "Artist", title: "Song", album: "Album", duration: 200 };
const searchKey = `track-links:${digest(JSON.stringify([norm(song.artist), norm(song.title)]))}`;
const linkKey = "track-links:apple:456:123";
const candidate = { trackId: 123, collectionId: 456, album: "album", duration: 200 };
const appleLink = { appleMusic: "https://music.apple.com/us/album/456?i=123" };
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
  state.resolveGate = undefined;
  fetchSpy.mockClear();
});

afterAll(() => {
  fetchSpy.mockRestore();
});

test("a cached answer is returned without asking either service", async () => {
  const cached = { ...appleLink, spotify: "https://open.spotify.com/track/x" };
  state.cache.set(searchKey, { candidates: [candidate], searchedAt: Date.now() - DAY });
  state.cache.set(linkKey, cached);

  expect(await resolveTrackLinks(song)).toEqual(cached);
  expect(state.fetches).toEqual([]);
  expect(state.sets).toEqual([]);
});

test("a cached empty answer is not looked up again", async () => {
  state.cache.set(searchKey, { candidates: [], searchedAt: Date.now() });

  expect(await resolveTrackLinks(song)).toEqual({});
  expect(state.fetches).toEqual([]);
});

test("a cold cache answers immediately and resolves the links in the background", async () => {
  state.search = { body: { results: [result()] } };
  state.resolve = { body: { spotify: "a".repeat(22) } };
  const gate = Promise.withResolvers<void>();
  state.resolveGate = gate.promise;
  const links = {
    appleMusic: "https://music.apple.com/us/album/456?i=123",
    spotify: `https://open.spotify.com/track/${"a".repeat(22)}`,
  };

  try {
    expect(await resolveTrackLinks(song)).toEqual({ pending: true });
    expect(state.fetches).toHaveLength(1);
    for (let i = 0; i < 200 && !state.cache.has(searchKey); i++) await Bun.sleep(1);
    expect(await resolveTrackLinks(song)).toEqual({ ...appleLink, pending: true });
    expect(state.cache.has(linkKey)).toBe(false);
  } finally {
    gate.resolve();
  }

  for (let i = 0; i < 200 && !state.cache.has(linkKey); i++) await Bun.sleep(1);
  expect(state.sets).toEqual([
    { key: searchKey, value: { candidates: [candidate], searchedAt: expect.any(Number) }, ttl: 90 * DAY },
    { key: linkKey, value: links, ttl: 90 * DAY },
  ]);
  expect(await resolveTrackLinks(song)).toEqual(links);
  expect(state.fetches).toHaveLength(2);
});

test("a cold cache keeps one background lookup for concurrent requests", async () => {
  state.search = { body: { results: [] } };

  expect(await Promise.all([resolveTrackLinks(song), resolveTrackLinks(song)])).toEqual([
    { pending: true },
    { pending: true },
  ]);
  expect(state.fetches).toHaveLength(1);

  for (let i = 0; i < 200 && !state.cache.has(searchKey); i++) await Bun.sleep(1);
  expect(state.cache.has(searchKey)).toBe(true);
});

test("normalized spellings and compatible album and duration variants share the cached answer", async () => {
  state.cache.set(searchKey, { candidates: [candidate], searchedAt: Date.now() });
  state.cache.set(linkKey, appleLink);

  expect(
    await resolveTrackLinks({ ...song, artist: "  ARTIST ", album: "Edition", title: "song", duration: 203 })
  ).toEqual(appleLink);
  expect(await resolveTrackLinks({ ...song, title: "Song (feat. Someone Else)" })).toEqual(appleLink);
  expect(state.fetches).toEqual([]);
});

test("a duration miss does not hide another recording or reuse its cached links", async () => {
  const live = { ...song, album: "Live", duration: 250 };
  const miss = { ...song, duration: 225 };
  const liveKey = "track-links:apple:20:2";
  const liveLink = { appleMusic: "https://music.apple.com/us/album/20?i=2" };
  state.search = {
    body: {
      results: [result(), result({ collectionName: "Live", trackTimeMillis: 250_000, trackId: 2, collectionId: 20 })],
    },
  };

  expect(await refreshTrackLinks(miss)).toEqual({});
  expect(await Promise.all([resolveTrackLinks(song), resolveTrackLinks(live), resolveTrackLinks(live)])).toEqual([
    { ...appleLink, pending: true },
    { ...liveLink, pending: true },
    { ...liveLink, pending: true },
  ]);
  for (let i = 0; i < 200 && !(state.cache.has(linkKey) && state.cache.has(liveKey)); i++) await Bun.sleep(1);

  expect(await resolveTrackLinks(song)).toEqual(appleLink);
  expect(await resolveTrackLinks(live)).toEqual(liveLink);
  expect(await resolveTrackLinks(miss)).toEqual({});
  expect(state.fetches).toHaveLength(3);
});

test("a duration miss against an older search can find another recording", async () => {
  state.cache.set(searchKey, { candidates: [{ ...candidate, duration: 250 }], searchedAt: Date.now() - DAY });
  state.search = { body: { results: [result()] } };

  expect(await resolveTrackLinks(song)).toEqual({ pending: true });
  for (let i = 0; i < 200 && !state.cache.has(linkKey); i++) await Bun.sleep(1);
  expect(await resolveTrackLinks(song)).toEqual(appleLink);
  expect(state.fetches).toHaveLength(2);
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
  expect(search.searchParams.get("term")).toBe("song artist");
  expect(search.searchParams.get("entity")).toBe("song");
  expect(search.searchParams.get("country")).toBe("US");
  expect(search.searchParams.get("limit")).toBe("50");
  expect(state.fetches[1]).toBe("https://link.binimum.org/api/v1/resolve/apple_music/123");
  expect(state.sets).toEqual([
    { key: searchKey, value: { candidates: [candidate], searchedAt: expect.any(Number) }, ttl: 90 * DAY },
    {
      key: linkKey,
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
  expect(state.sets).toEqual([{ key: searchKey, value: { candidates: [], searchedAt: expect.any(Number) }, ttl: DAY }]);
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
        result({ trackTimeMillis: "200000" }),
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

  const other = { ...song, album: "OTHER ALBUM" };
  expect(await resolveTrackLinks(other)).toEqual({
    appleMusic: "https://music.apple.com/us/album/10?i=1",
    pending: true,
  });
  for (let i = 0; i < 200 && !state.cache.has("track-links:apple:10:1"); i++) await Bun.sleep(1);
  expect(await resolveTrackLinks(other)).toEqual({ appleMusic: "https://music.apple.com/us/album/10?i=1" });
  expect(state.fetches).toHaveLength(3);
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
  expect(state.sets.at(-1)).toEqual({ key: linkKey, value: links, ttl: HOUR });
});

test("a resolution service that does not know the track caches the Apple link for longer", async () => {
  state.search = { body: { results: [result()] } };
  state.resolve = { status: 404, body: {} };

  const links = { appleMusic: "https://music.apple.com/us/album/456?i=123" };
  expect(await refreshTrackLinks(song)).toEqual(links);
  expect(state.sets.at(-1)).toEqual({ key: linkKey, value: links, ttl: 90 * DAY });
});

test("a network failure asking the resolver keeps the Apple link for an hour", async () => {
  state.search = { body: { results: [result()] } };
  state.resolveThrows = true;

  expect(await refreshTrackLinks(song)).toEqual({
    appleMusic: "https://music.apple.com/us/album/456?i=123",
  });
  expect(state.sets.at(-1)?.ttl).toBe(HOUR);
});

test("malformed platform ids are left out", async () => {
  state.search = { body: { results: [result()] } };
  state.resolve = {
    body: { spotify: "too-short", tidal: "12a", youtube: "too-long-id!" },
  };

  expect(await refreshTrackLinks(song)).toEqual({
    appleMusic: "https://music.apple.com/us/album/456?i=123",
  });
  expect(state.sets.at(-1)?.ttl).toBe(90 * DAY);
});

test("an unreadable resolver body keeps the Apple link", async () => {
  state.search = { body: { results: [result()] } };
  state.resolve = { invalidJson: true };

  expect(await refreshTrackLinks(song)).toEqual({
    appleMusic: "https://music.apple.com/us/album/456?i=123",
  });
});
