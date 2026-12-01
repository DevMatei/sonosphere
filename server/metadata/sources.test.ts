import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import type { ArtistCredit } from "../../shared/credits";

type Fetch = { url: string; init?: RequestInit };
type CacheCall = { source: string; method: string; params: readonly string[]; lane: string };
type Set = { key: string; value: unknown; ttl: number };

const UUID = "11111111-1111-1111-1111-111111111111";
const UUID2 = "22222222-2222-2222-2222-222222222222";

const state = {
  fetches: [] as Fetch[],
  responses: [] as unknown[],
  kv: new Map<string, unknown>(),
  gets: [] as string[],
  sets: [] as Set[],
  attempts: [] as string[],
  attemptResult: true,
  cache: [] as CacheCall[],
  catalogueOn: true,
  spotifyCalls: [] as { path: string; spare: boolean }[],
  spotifyResult: null as unknown,
  spotifyResults: [] as unknown[],
  spotifyError: null as unknown,
  mbdbOn: false,
  mbdbCalls: [] as string[],
  mbdbResults: new Map<string, unknown>(),
  mbdbErrors: new Map<string, unknown>(),
  mbdbPauses: [] as unknown[],
};

mock.module("../kv", () => ({
  attempt: async (key: string) => {
    state.attempts.push(key);
    return state.attemptResult;
  },
  getJson: async (key: string) => {
    state.gets.push(key);
    return state.kv.get(key) ?? null;
  },
  setJson: async (key: string, value: unknown, ttl: number) => {
    state.sets.push({ key, value, ttl });
    state.kv.set(key, value);
  },
}));
mock.module("../spotify/service", () => {
  class NoCapacity extends Error {}
  return {
    NoCapacity,
    catalogueGet: async (path: string, spare: boolean) => {
      state.spotifyCalls.push({ path, spare });
      if (state.spotifyError) throw state.spotifyError;
      if (state.spotifyResults.length) return state.spotifyResults.shift();
      return state.spotifyResult;
    },
  };
});
mock.module("../spotify/catalogue", () => ({
  spotifyCatalogue: () => state.catalogueOn,
}));
mock.module("./mbdb", () => {
  const lookup = (name: string) => async () => {
    state.mbdbCalls.push(name);
    if (state.mbdbErrors.has(name)) throw state.mbdbErrors.get(name);
    return state.mbdbResults.get(name) ?? null;
  };
  return {
    available: () => state.mbdbOn,
    pause: (error: unknown) => {
      state.mbdbPauses.push(error);
    },
    artist: lookup("artist"),
    spotifyId: lookup("spotifyId"),
    album: lookup("album"),
    discography: lookup("discography"),
    track: lookup("track"),
    trackList: lookup("trackList"),
    releaseTypes: lookup("releaseTypes"),
  };
});
mock.module("./source-cache", () => ({
  cachedLookup: async (
    source: string,
    method: string,
    params: readonly string[],
    load: () => Promise<unknown>,
    lane = ""
  ) => {
    state.cache.push({ source, method, params, lane });
    return load();
  },
}));
mock.module("../../shared/log", () => ({
  logger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }),
}));

const src = await import("./sources");

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
const bytes = (body: Uint8Array<ArrayBuffer>, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers });
const fail = (error: unknown) => () => {
  throw error;
};

const originalFetch = globalThis.fetch;
const originalSite = process.env.SITE_URL;

beforeEach(() => {
  state.fetches = [];
  state.responses = [];
  state.kv.clear();
  state.gets = [];
  state.sets = [];
  state.attempts = [];
  state.attemptResult = true;
  state.cache = [];
  state.catalogueOn = true;
  state.spotifyCalls = [];
  state.spotifyResult = null;
  state.spotifyResults = [];
  state.spotifyError = null;
  state.mbdbOn = false;
  state.mbdbCalls = [];
  state.mbdbResults = new Map();
  state.mbdbErrors = new Map();
  state.mbdbPauses = [];
  delete process.env.SITE_URL;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    state.fetches.push({ url, init });
    const response = state.responses.shift();
    if (response === undefined) throw new Error(`unexpected fetch: ${url}`);
    if (typeof response === "function") return (response as () => Response | Promise<Response>)();
    return response as Response;
  }) as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = originalFetch;
  if (originalSite === undefined) delete process.env.SITE_URL;
  else process.env.SITE_URL = originalSite;
});

test("artistCredits tidies names, keeps string attributes and drops non-credits", () => {
  const credits = src.artistCredits({
    relations: [
      {
        type: "member of band",
        artist: { id: UUID, name: "Don’t Stop" },
        attributes: ["guitar", 7],
        begin: "2000",
        end: "2005",
        ended: true,
      },
      { type: "tribute", artist: { id: UUID2, name: "Tribute" } },
      { type: "member of band", artist: { id: "not-a-uuid", name: "Bad" } },
      { type: "founder", artist: { id: UUID2, name: "Anti‐Hero" } },
      {
        type: "member of band",
        artist: { id: UUID, name: "Don’t Stop" },
        attributes: ["guitar", 7],
        begin: "2000",
        end: "2005",
        ended: true,
      },
    ],
  });

  expect(credits).toEqual([
    {
      mbid: UUID2,
      name: "Anti-Hero",
      role: "founder",
      attributes: [],
      begin: "",
      end: "",
      ended: false,
    },
    {
      mbid: UUID,
      name: "Don't Stop",
      role: "member of band",
      attributes: ["guitar"],
      begin: "2000",
      end: "2005",
      ended: true,
    },
  ] satisfies ArtistCredit[]);
});

test("artistCredits handles a missing or malformed relations list", () => {
  expect(src.artistCredits(null)).toEqual([]);
  expect(src.artistCredits({ relations: "nope" })).toEqual([]);
  expect(src.artistCredits({ relations: [null, 4] })).toEqual([]);
});

test("the MusicBrainz agent names the site when SITE_URL is set", () => {
  expect(src.agent()).toBe("Sonosphere/1.0");

  process.env.SITE_URL = "https://sonosphere.test";
  expect(src.agent()).toBe("Sonosphere/1.0 ( https://sonosphere.test )");
});

test("mbCredits reads an artist's relations and links to them", async () => {
  state.responses = [
    json({
      relations: [{ type: "member of band", artist: { id: UUID2, name: "Member" } }],
    }),
  ];

  expect(await src.mbCredits("artist", UUID, "Artist", "")).toEqual({
    items: [
      {
        mbid: UUID2,
        name: "Member",
        role: "member of band",
        attributes: [],
        begin: "",
        end: "",
        ended: false,
      },
    ],
    source: `https://musicbrainz.org/artist/${UUID}`,
  });
  expect(state.fetches[0]!.url).toContain(`/artist/${UUID}`);
  expect(state.fetches[0]!.url).toContain("inc=artist-rels");
});

test("mbCredits rejects a missing or malformed MusicBrainz id without asking", async () => {
  expect(await src.mbCredits("artist", "bad", "Artist", "")).toEqual({ items: [], source: null });
  expect(state.fetches).toHaveLength(0);
});

test("mbCredits includes work credits in the recording lookup", async () => {
  state.responses = [
    json({
      relations: [
        { type: "performer", artist: { id: UUID, name: "Performer" } },
        {
          type: "performance",
          work: { id: UUID2, relations: [{ type: "composer", artist: { id: UUID2, name: "Writer" } }] },
        },
      ],
    }),
  ];

  const credits = await src.mbCredits("track", UUID, "Artist", "Song");

  expect(credits.source).toBe(`https://musicbrainz.org/recording/${UUID}`);
  expect(credits.items.map((i) => `${i.role}:${i.name}`)).toEqual(["performer:Performer", "composer:Writer"]);
  expect(state.fetches).toHaveLength(1);
  const url = new URL(state.fetches[0]!.url);
  expect(url.pathname).toBe(`/ws/2/recording/${UUID}`);
  expect(url.searchParams.get("inc")).toBe("artist-rels+work-rels+work-level-rels");
});

test("mbCredits browses official release credits while the release group lookup is in flight", async () => {
  const group = Promise.withResolvers<Response>();
  state.responses = [
    () => group.promise,
    json({
      releases: [
        {
          id: UUID2,
          date: "2005-01-01",
          relations: [{ type: "remixer", artist: { id: UUID2, name: "Remixer" } }],
        },
        {
          id: UUID,
          date: "2001-01-01",
          relations: [{ type: "mastered by", artist: { id: UUID2, name: "Engineer" } }],
        },
      ],
    }),
  ];

  const pending = src.mbCredits("album", UUID, "Artist", "Album");
  await Bun.sleep(0);
  const started = state.fetches.map(({ url }) => new URL(url));
  group.resolve(json({ relations: [{ type: "producer", artist: { id: UUID, name: "Producer" } }] }));
  const credits = await pending;

  expect(credits.items.map((i) => i.role)).toEqual(["producer", "mastered by"]);
  expect(credits.source).toBe(`https://musicbrainz.org/release-group/${UUID}`);
  expect(started.map((url) => url.pathname)).toEqual([`/ws/2/release-group/${UUID}`, "/ws/2/release"]);
  expect(Object.fromEntries(started[1]!.searchParams)).toEqual({
    fmt: "json",
    inc: "artist-rels",
    limit: "10",
    "release-group": UUID,
    status: "official",
  });
  expect(state.fetches).toHaveLength(2);
});

test("mbArtist prefers the local copy while it answers", async () => {
  state.mbdbOn = true;
  state.mbdbResults.set("artist", { mbid: UUID, name: "Local" });

  expect(await src.mbArtist("Artist")).toEqual({ mbid: UUID, name: "Local" });
  expect(state.fetches).toHaveLength(0);
  expect(state.mbdbPauses).toHaveLength(0);
});

test("mbArtist falls back to the API and pauses the local copy on failure", async () => {
  const failure = new Error("connection lost");
  state.mbdbOn = true;
  state.mbdbErrors.set("artist", failure);
  state.responses = [json({ artists: [{ id: UUID, name: "Artist", score: 95 }] })];

  expect(await src.mbArtist("Artist")).toEqual({ mbid: UUID, name: "Artist" });
  expect(state.mbdbPauses).toEqual([failure]);
  expect(state.fetches[0]!.url).toContain("https://musicbrainz.org/ws/2/artist");
});

test("mbArtist API matching needs the same name and a high score", async () => {
  state.responses = [json({ artists: [{ id: UUID, name: "Other", score: 100 }] })];
  expect(await src.mbArtist("Artist")).toBeNull();

  state.responses = [json({ artists: [{ id: UUID, name: "Artist", score: 89 }] })];
  expect(await src.mbArtist("Artist")).toBeNull();

  state.responses = [json({ artists: [{ id: UUID, name: "The Artist", score: 95 }] })];
  expect(await src.mbArtist("artist")).toEqual({ mbid: UUID, name: "The Artist" });
});

test("mbAlbum prefers a plain release group and maps its fields", async () => {
  state.responses = [
    json({
      "release-groups": [
        {
          id: "compilation",
          title: "Album",
          "artist-credit": [{ name: "Artist", joinphrase: "" }],
          "first-release-date": "1999",
          "primary-type": "Album",
          "secondary-types": ["Compilation"],
        },
        {
          id: UUID,
          title: "Album",
          "artist-credit": [{ name: "Artist" }],
          "first-release-date": "2001-01-01",
          "primary-type": "Album",
          "secondary-types": [],
        },
      ],
    }),
  ];

  expect(await src.mbAlbum("Artist", "Album")).toEqual({
    mbid: UUID,
    title: "Album",
    artist: "Artist",
    date: "2001-01-01",
    type: "Album",
  });
});

test("mbAlbum falls back to the first hit when none is plain", async () => {
  state.responses = [
    json({
      "release-groups": [
        {
          id: UUID,
          title: "Album",
          "artist-credit": [{ name: "Artist" }],
          "first-release-date": "",
          "primary-type": "Album",
          "secondary-types": ["Live"],
        },
      ],
    }),
  ];

  expect(await src.mbAlbum("Artist", "Album")).toEqual({
    mbid: UUID,
    title: "Album",
    artist: "Artist",
    date: null,
    type: "Album",
  });
});

test("mbAlbum returns null when no group matches the artist and title", async () => {
  state.responses = [json({ "release-groups": [{ id: UUID, title: "Other", "artist-credit": [{ name: "Artist" }] }] })];
  expect(await src.mbAlbum("Artist", "Album")).toBeNull();
});

test("mbDiscography stops on a short page and sorts oldest first", async () => {
  state.responses = [
    json({
      "release-groups": [
        {
          id: "later",
          title: "Later",
          "artist-credit": [{ name: "Artist" }],
          "first-release-date": "2010",
          "primary-type": "Album",
          "secondary-types": [],
        },
        {
          id: "live",
          title: "Live",
          "artist-credit": [{ name: "Artist" }],
          "first-release-date": "2005",
          "primary-type": "Album",
          "secondary-types": ["Live"],
        },
        {
          id: "first",
          title: "First",
          "artist-credit": [{ name: "Artist" }],
          "first-release-date": "2000",
          "primary-type": "EP",
          "secondary-types": [],
        },
      ],
    }),
  ];

  expect((await src.mbDiscography(UUID)).map((a) => a.title)).toEqual(["First", "Later"]);
  expect(state.fetches).toHaveLength(1);
});

test("mbDiscography follows a full page to the next offset", async () => {
  const page = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => ({
      id: `${prefix}-${i}`,
      title: `${prefix} ${i}`,
      "artist-credit": [{ name: "Artist" }],
      "first-release-date": "2000",
      "primary-type": "Album",
      "secondary-types": [],
    }));

  state.responses = [json({ "release-groups": page("first", 100) }), json({ "release-groups": page("second", 1) })];

  expect(await src.mbDiscography(UUID)).toHaveLength(101);
  expect(state.fetches).toHaveLength(2);
  expect(state.fetches[0]!.url).toContain("offset=0");
  expect(state.fetches[1]!.url).toContain("offset=100");
});

test("mbTrack chooses an official album release", async () => {
  state.responses = [
    json({
      recordings: [
        {
          id: UUID,
          title: "Song",
          score: 95,
          length: 200_000,
          "artist-credit": [{ name: "Artist" }],
          releases: [
            {
              status: "Official",
              date: "2001-01-01",
              "release-group": { id: UUID2, title: "Album", "primary-type": "Album", "secondary-types": [] },
            },
          ],
        },
      ],
    }),
  ];

  expect(await src.mbTrack("Artist", "Song")).toEqual({
    title: "Song",
    artist: "Artist",
    seconds: 200,
    album: { mbid: UUID2, title: "Album", artist: "Artist", date: "2001-01-01", type: "Album" },
  });
});

test("mbTrack retries the search without the official-status filter", async () => {
  state.responses = [
    json({ recordings: [] }),
    json({
      recordings: [
        {
          id: UUID,
          title: "Song",
          score: 90,
          "artist-credit": [{ name: "Artist" }],
          releases: [],
        },
      ],
    }),
  ];

  expect(await src.mbTrack("Artist", "Song")).toEqual({
    title: "Song",
    artist: "Artist",
    seconds: 0,
    album: null,
  });
  expect(state.fetches[0]!.url).toContain("status%3Aofficial");
  expect(state.fetches[1]!.url).not.toContain("status%3Aofficial");
});

test("mbTrack ignores live takes and videos when choosing a recording", async () => {
  state.responses = [
    json({
      recordings: [
        { id: UUID, title: "Song", score: 95, disambiguation: "live", "artist-credit": [{ name: "Artist" }] },
        { id: UUID2, title: "Song", score: 95, video: true, "artist-credit": [{ name: "Artist" }] },
        {
          id: "studio",
          title: "Song",
          score: 85,
          length: 210_000,
          "artist-credit": [{ name: "Artist" }],
          releases: [],
        },
      ],
    }),
    json({ releases: [] }),
  ];

  expect((await src.mbTrack("Artist", "Song"))?.seconds).toBe(210);
});

test("mbTrack returns null when the search finds nothing", async () => {
  state.responses = [json({ recordings: [] }), json({ recordings: [] })];
  expect(await src.mbTrack("Artist", "Song")).toBeNull();
});

test("mbTrackList prefers the earliest release and then the home country", async () => {
  state.responses = [
    json({
      releases: [
        {
          id: "later",
          date: "2002-01-01",
          country: "US",
          media: [{ format: "CD", tracks: [{ title: "Later", length: 100_000 }] }],
        },
        {
          id: "first",
          date: "2001-01-01",
          country: "XW",
          media: [
            { format: "CD", tracks: [{ title: "First", length: 200_000 }] },
            { format: "DVD", tracks: [{ title: "Video", length: 300_000 }] },
          ],
        },
        { id: "empty", date: "2000-01-01", media: [{ format: "CD", tracks: [] }] },
      ],
    }),
  ];

  expect(await src.mbTrackList(UUID)).toEqual([{ title: "First", seconds: 200 }]);
});

test("mbTrackList uses the recording title and length when the track omits them", async () => {
  state.responses = [
    json({
      releases: [
        {
          id: "release",
          date: "2001-01-01",
          country: "US",
          media: [{ format: "CD", tracks: [{ title: "", recording: { title: "From recording", length: 210_000 } }] }],
        },
      ],
    }),
  ];

  expect(await src.mbTrackList(UUID)).toEqual([{ title: "From recording", seconds: 210 }]);
});

test("mbTrackList is empty when no release carries tracks", async () => {
  state.responses = [json({ releases: [{ id: "empty", media: [] }] })];
  expect(await src.mbTrackList(UUID)).toEqual([]);
});

test("mbReleaseTypes asks for the release groups in one search", async () => {
  state.responses = [json({ "release-groups": [{ id: UUID, "primary-type": "Album" }] })];

  expect(await src.mbReleaseTypes([UUID, UUID2])).toEqual(
    new Map([
      [UUID, "Album"],
      [UUID2, ""],
    ])
  );
  expect(state.fetches).toHaveLength(1);
  expect(state.fetches[0]!.url).toContain("rgid%3A");
});

test("mbSpotifyId reads the Spotify relation", async () => {
  state.responses = [
    json({
      relations: [
        { url: { resource: "https://example.test/not-spotify" } },
        { url: { resource: "https://open.spotify.com/artist/0123456789abcdefghijkl" } },
      ],
    }),
  ];

  expect(await src.mbSpotifyId(UUID)).toBe("0123456789abcdefghijkl");

  state.responses = [json({ relations: [{ url: { resource: "https://open.spotify.com/artist/short" } }] })];
  expect(await src.mbSpotifyId(UUID)).toBeNull();
});

test("wikiPhotos ignores ids that are not MusicBrainz ids", async () => {
  expect(await src.wikiPhotos(["bad", "also-bad"])).toEqual(new Map());
  expect(state.fetches).toHaveLength(0);
});

test("wikiPhotos maps Commons files to 500px pictures", async () => {
  state.responses = [
    json({
      results: {
        bindings: [
          {
            mbid: { value: UUID },
            image: { value: "https://commons.wikimedia.org/wiki/Special:FilePath/Artist.jpg" },
          },
          { mbid: { value: UUID2 }, image: { value: "https://example.test/no-file" } },
          { mbid: { value: "bad" }, image: { value: "whatever" } },
        ],
      },
    }),
  ];

  expect(await src.wikiPhotos([UUID, UUID2])).toEqual(
    new Map([
      [
        UUID,
        {
          url: "https://commons.wikimedia.org/wiki/Special:FilePath/Artist.jpg?width=500",
          width: null,
          height: null,
        },
      ],
    ])
  );
});

test("wikiPhotos rests Wikidata when it is too busy", async () => {
  state.responses = [new Response(null, { status: 429, headers: { "retry-after": "120" } })];

  await expect(src.wikiPhotos([UUID])).rejects.toBeInstanceOf(src.Busy);

  expect(state.sets).toContainEqual({ key: "meta-pause:wikidata", value: 1, ttl: 120_000 });
});

test("wikiPhotos reports other HTTP failures and pauses on a timeout", async () => {
  state.responses = [new Response(null, { status: 400 })];
  await expect(src.wikiPhotos([UUID])).rejects.toThrow("Wikidata answered 400");

  state.responses = [fail(Object.assign(new Error("timed out"), { name: "TimeoutError" }))];
  await expect(src.wikiPhotos([UUID])).rejects.toBeInstanceOf(src.Busy);
  expect(state.sets).toContainEqual({ key: "meta-pause:wikidata", value: 1, ttl: 60_000 });
});

test("wikiPhotos does not fetch while Wikidata is resting", async () => {
  state.kv.set("meta-pause:wikidata", 1);

  await expect(src.wikiPhotos([UUID])).rejects.toBeInstanceOf(src.Busy);
  expect(state.fetches).toHaveLength(0);
});

test("coverArt returns null when the archive has no usable picture", async () => {
  state.responses = [new Response(null, { status: 404 })];
  expect(await src.coverArt(UUID)).toBeNull();

  state.responses = [new Response(null, { status: 403 })];
  expect(await src.coverArt(UUID)).toBeNull();

  state.responses = [new Response(null, { status: 500 })];
  expect(await src.coverArt(UUID)).toBeNull();

  state.responses = [bytes(new Uint8Array())];
  expect(await src.coverArt(UUID)).toBeNull();
});

test("coverArt returns the bytes of the front cover", async () => {
  state.responses = [bytes(new Uint8Array([1, 2, 3]))];

  expect(await src.coverArt(UUID, "release")).toEqual(new Uint8Array([1, 2, 3]));
  expect(state.fetches[0]!.url).toContain(`/release/${UUID}/front-1200`);
});

test("coverArt refuses a picture over the size limit", async () => {
  state.responses = [bytes(new Uint8Array([1]), 200, { "content-length": "15000001" })];
  expect(await src.coverArt(UUID)).toBeNull();
});

test("coverArt rests the archive when it is rate limited", async () => {
  state.responses = [new Response(null, { status: 429, headers: { "retry-after": "30" } })];
  await expect(src.coverArt(UUID)).rejects.toBeInstanceOf(src.Busy);
  expect(state.sets).toContainEqual({ key: "meta-pause:caa", value: 1, ttl: 30_000 });
});

test("coverArt rests the archive when it is unreachable", async () => {
  state.responses = [fail(Object.assign(new Error("timeout"), { name: "TimeoutError" }))];
  await expect(src.coverArt(UUID)).rejects.toBeInstanceOf(src.Busy);
  expect(state.sets).toContainEqual({ key: "meta-pause:caa", value: 1, ttl: 60_000 });
});

test("coverArt passes an unexpected HTTP error on", async () => {
  state.responses = [new Response(null, { status: 400 })];
  await expect(src.coverArt(UUID)).rejects.toThrow("Cover Art Archive answered 400");
});

test("Spotify lookups refuse to run when the catalogue is off", async () => {
  state.catalogueOn = false;

  await expect(src.spArtist("Artist")).rejects.toBeInstanceOf(src.Busy);
  expect(state.spotifyCalls).toHaveLength(0);
  expect(await src.spotifyResting()).toBe(true);
});

test("Spotify lookups rest when every app is out of capacity", async () => {
  const { NoCapacity } = await import("../spotify/service");
  state.spotifyError = new NoCapacity();

  await expect(src.spArtist("Artist")).rejects.toBeInstanceOf(src.Busy);

  expect(state.sets).toContainEqual({ key: "meta-pause:spotify", value: 1, ttl: 15_000 });
  expect(await src.spotifyResting()).toBe(true);
});

test("a spare-time Spotify lookup does not pause the interactive lane", async () => {
  const { NoCapacity } = await import("../spotify/service");
  state.spotifyError = new NoCapacity();

  await expect(src.inSpareTime(() => src.spArtist("Artist"))).rejects.toBeInstanceOf(src.Busy);

  expect(state.sets.some((s) => s.key === "meta-pause:spotify")).toBe(false);
  expect(state.cache.at(-1)!.lane).toBe("spare");
});

test("spArtist reads an artist by id and picks a reasonable picture", async () => {
  state.spotifyResult = {
    id: "sp-1",
    name: "Don’t Stop",
    images: [
      { url: "http://insecure.test/a.jpg", width: 300 },
      { url: "https://images.test/large.jpg", width: 2000, height: 2000 },
      { url: "https://images.test/medium.jpg", width: 640, height: 640 },
    ],
  };

  expect(await src.spArtist("Artist", "sp-1")).toEqual({
    id: "sp-1",
    name: "Don't Stop",
    picture: { url: "https://images.test/medium.jpg", width: 640, height: 640 },
  });
  expect(state.spotifyCalls[0]!.path).toBe("/artists/sp-1");
});

test("spArtist searches by name and refuses a different artist", async () => {
  state.spotifyResult = {
    artists: { items: [{ id: "sp-1", name: "The Artist", images: [] }] },
  };

  expect(await src.spArtist("artist")).toEqual({ id: "sp-1", name: "The Artist", picture: null });

  state.spotifyResult = { artists: { items: [{ id: "sp-2", name: "Other", images: [] }] } };
  expect(await src.spArtist("Artist")).toBeNull();
});

test("spAlbum needs the album and an artist to match", async () => {
  state.spotifyResult = {
    albums: {
      items: [
        {
          id: "sp-album",
          name: "Album",
          artists: [{ name: "Someone else" }],
          release_date: "2001-01-01",
          images: [{ url: "https://images.test/cover.jpg", width: 600, height: 600 }],
        },
        {
          id: "sp-album-2",
          name: "Album",
          artists: [{ name: "Artist" }],
          release_date: "2001-01-01",
          images: [{ url: "https://images.test/cover.jpg", width: 600, height: 600 }],
        },
      ],
    },
  };

  expect(await src.spAlbum("Artist", "Album")).toEqual({
    id: "sp-album-2",
    title: "Album",
    artist: "Artist",
    date: "2001-01-01",
    picture: { url: "https://images.test/cover.jpg", width: 600, height: 600 },
  });

  state.spotifyResult = { albums: { items: [] } };
  expect(await src.spAlbum("Artist", "Album")).toBeNull();
});

test("spTrack prefers the album version and hides a compilation", async () => {
  state.spotifyResult = {
    tracks: {
      items: [
        {
          id: "single",
          name: "Song",
          artists: [{ name: "Artist" }],
          duration_ms: 200_000,
          album: { id: "comp", name: "Compilation", album_type: "compilation", artists: [{ name: "Artist" }] },
        },
        {
          id: "album",
          name: "Song",
          artists: [{ name: "Artist" }],
          duration_ms: 210_000,
          album: {
            id: "sp-album",
            name: "Album",
            album_type: "album",
            artists: [{ name: "Artist" }],
            release_date: "2001-01-01",
            images: [],
          },
        },
      ],
    },
  };

  expect(await src.spTrack("Artist", "Song")).toEqual({
    title: "Song",
    artist: "Artist",
    seconds: 210,
    album: {
      id: "sp-album",
      title: "Album",
      artist: "Artist",
      date: "2001-01-01",
      picture: null,
    },
  });

  state.spotifyResult = {
    tracks: {
      items: [
        {
          id: "single",
          name: "Song",
          artists: [{ name: "Artist" }],
          duration_ms: 200_000,
          album: { id: "comp", name: "Compilation", album_type: "compilation", artists: [{ name: "Artist" }] },
        },
      ],
    },
  };
  expect((await src.spTrack("Artist", "Song"))?.album).toBeNull();
});

test("spTrackList fetches the remaining pages from Spotify's total", async () => {
  state.spotifyResults = [
    {
      items: [
        { name: "One", duration_ms: 100_000 },
        { name: "Two", duration_ms: 110_000 },
      ],
      total: 120,
    },
    { items: [{ name: "Three", duration_ms: 120_000 }] },
    { items: [{ name: "Four", duration_ms: 130_000 }] },
  ];

  expect(await src.spTrackList("sp")).toEqual([
    { title: "One", seconds: 100 },
    { title: "Two", seconds: 110 },
    { title: "Three", seconds: 120 },
    { title: "Four", seconds: 130 },
  ]);
  expect(state.spotifyCalls.map((c) => c.path)).toEqual([
    "/albums/sp/tracks?limit=50",
    "/albums/sp/tracks?limit=50&offset=50",
    "/albums/sp/tracks?limit=50&offset=100",
  ]);
});

test("spTrackList stops when Spotify returns nothing", async () => {
  state.spotifyResult = null;
  expect(await src.spTrackList("sp")).toEqual([]);
  expect(state.spotifyCalls).toHaveLength(1);
});

test("lastfmCall returns the first key's answer", async () => {
  state.responses = [json({ artist: { name: "Artist" } })];

  expect(await src.lastfmCall({ method: "artist.getinfo", artist: "Artist" })).toEqual({
    status: 200,
    body: { artist: { name: "Artist" } },
  });

  const url = new URL(state.fetches[0]!.url);
  expect(url.host).toBe("ws.audioscrobbler.com");
  expect(url.searchParams.get("method")).toBe("artist.getinfo");
  expect(url.searchParams.get("format")).toBe("json");
  expect(url.searchParams.get("api_key")).toBeTruthy();
});

test("lastfmCall skips a key that is resting", async () => {
  state.kv.set("lastfm-key-rest:0", 1);
  state.responses = [json({ ok: true })];

  expect(await src.lastfmCall({ method: "artist.getinfo" })).toEqual({ status: 200, body: { ok: true } });
  expect(state.fetches).toHaveLength(1);
  expect(new URL(state.fetches[0]!.url).searchParams.get("api_key")).not.toBe(
    new URL("https://x.test/?api_key=65fb65f79427db8ce5626269c0d7fa2b").searchParams.get("api_key")
  );
});

test("lastfmCall rests an invalid key for an hour and tries the next", async () => {
  state.responses = [json({ error: 10 }), json({ ok: true })];

  expect(await src.lastfmCall({ method: "artist.getinfo" })).toEqual({ status: 200, body: { ok: true } });

  expect(state.sets).toContainEqual({ key: "lastfm-key-rest:0", value: 1, ttl: 3_600_000 });
  expect(state.fetches).toHaveLength(2);
});

test("lastfmCall rests a rate-limited key for a minute", async () => {
  state.responses = [json({ error: 29 }), json({ ok: true })];

  await src.lastfmCall({ method: "artist.getinfo" });

  expect(state.sets).toContainEqual({ key: "lastfm-key-rest:0", value: 1, ttl: 60_000 });
});

test("lastfmCall rests a key whose answer could not be read", async () => {
  state.responses = [new Response("not json", { status: 200 })];

  expect(await src.lastfmCall({ method: "artist.getinfo" }, 1)).toBeNull();
  expect(state.sets[0]).toEqual({ key: "lastfm-key-rest:0", value: 1, ttl: 15_000 });
});

test("lastfmCall returns null when every key is resting", async () => {
  for (let i = 0; i < 11; i++) state.kv.set(`lastfm-key-rest:${i}`, 1);

  expect(await src.lastfmCall({ method: "artist.getinfo" })).toBeNull();
  expect(state.fetches).toHaveLength(0);
});

test("lfArtist needs the same name and validates the MusicBrainz id", async () => {
  state.responses = [
    json({ artist: { name: "Don’t Stop", mbid: UUID } }),
    json({ artist: { name: "Different", mbid: UUID } }),
    json({ artist: { name: "Artist", mbid: "bad" } }),
  ];

  expect(await src.lfArtist("Don't Stop")).toEqual({ name: "Don't Stop", mbid: UUID });
  expect(await src.lfArtist("Artist")).toBeNull();
  expect(await src.lfArtist("Artist")).toEqual({ name: "Artist", mbid: null });
});

test("lfAlbum reads an array track list, a picture and a release id", async () => {
  state.responses = [
    json({
      album: {
        name: "Album",
        artist: "Artist",
        mbid: UUID,
        image: [
          { size: "mega", "#text": "https://images.test/mega.jpg" },
          { size: "large", "#text": "https://images.test/large.jpg" },
        ],
        tracks: {
          track: [
            { name: "One", duration: 200 },
            { name: "Two", duration: "215" },
          ],
        },
      },
    }),
  ];

  expect(await src.lfAlbum("Artist", "Album")).toEqual({
    title: "Album",
    artist: "Artist",
    mbid: UUID,
    picture: { url: "https://images.test/mega.jpg", width: 300, height: 300 },
    tracks: [
      { title: "One", seconds: 200 },
      { title: "Two", seconds: 215 },
    ],
  });
});

test("lfAlbum handles a one-track album and refuses a mismatched one", async () => {
  state.responses = [
    json({
      album: {
        name: "Album",
        artist: "Artist",
        image: [],
        tracks: { track: { name: "Only", duration: 100 } },
      },
    }),
    json({ album: { name: "Other", artist: "Artist", tracks: { track: [] } } }),
  ];

  expect((await src.lfAlbum("Artist", "Album"))?.tracks).toEqual([{ title: "Only", seconds: 100 }]);
  expect(await src.lfAlbum("Artist", "Album")).toBeNull();
});

test("lfPicture skips the blank star and insecure URLs", async () => {
  state.responses = [
    json({
      album: {
        name: "Album",
        artist: "Artist",
        image: [
          { size: "mega", "#text": "https://lastfm.freetls.fastly.net/i/u/2a96cbd8b46e442fc41c2b86b821562f.png" },
          { size: "extralarge", "#text": "http://insecure.test/a.jpg" },
          { size: "large", "#text": "https://images.test/large.jpg" },
        ],
        tracks: { track: [] },
      },
    }),
  ];

  expect((await src.lfAlbum("Artist", "Album"))?.picture).toEqual({
    url: "https://images.test/large.jpg",
    width: null,
    height: null,
  });
});

test("lfTrack reads the album and duration in seconds", async () => {
  state.responses = [
    json({
      track: {
        name: "Song",
        artist: { name: "Artist" },
        duration: 215_000,
        album: { title: "Album", mbid: UUID2, image: [] },
      },
    }),
  ];

  expect(await src.lfTrack("Artist", "Song")).toEqual({
    title: "Song",
    artist: "Artist",
    seconds: 215,
    album: { title: "Album", mbid: UUID2, picture: null },
  });
});

test("lfTrack returns null for a different artist or track", async () => {
  state.responses = [
    json({ track: { name: "Other", artist: { name: "Artist" } } }),
    json({ track: { name: "Song", artist: { name: "Other" } } }),
  ];

  expect(await src.lfTrack("Artist", "Song")).toBeNull();
  expect(await src.lfTrack("Artist", "Song")).toBeNull();
});

test("a Last.fm miss comes back as null and another error surfaces", async () => {
  state.responses = [json({ error: 6 })];
  expect(await src.lfArtist("Artist")).toBeNull();

  state.responses = [json({ error: 3 })];
  await expect(src.lfArtist("Artist")).rejects.toThrow("Last.fm artist.getinfo answered error 3");
});

test("a Last.fm lookup with no working key rests the source", async () => {
  for (let i = 0; i < 11; i++) state.kv.set(`lastfm-key-rest:${i}`, 1);

  await expect(src.lfArtist("Artist")).rejects.toBeInstanceOf(src.Busy);
  expect(state.sets).toContainEqual({ key: "meta-pause:lastfm", value: 1, ttl: 15_000 });
});

test("a paused Last.fm is not asked again", async () => {
  state.kv.set("meta-pause:lastfm", 1);

  await expect(src.lfArtist("Artist")).rejects.toBeInstanceOf(src.Busy);
  expect(state.fetches).toHaveLength(0);
});
