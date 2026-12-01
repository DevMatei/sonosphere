import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";

type Call = { name: string; args: unknown[] };
type Set = { key: string; value: unknown; ttl: number };

const MONTH = 30 * 86400;

const state = {
  calls: [] as Call[],
  kv: new Map<string, unknown>(),
  kvErrorKey: null as string | null,
  kvError: null as unknown,
  sets: [] as Set[],
  attempts: [] as string[],
  attemptResult: true,
  exclusiveMiss: false,
  claimKinds: new Set(["artist", "album", "track"]),
  artistRows: new Map<number, Record<string, unknown>>(),
  artistRowError: null as Error | null,
  pictureless: [] as { id: number; name: string; spotifyId: string | null }[],
  copyFailing: new Set<string>(),
  wanted: new Set<string>(),
  wantedBatch: null as { token: string; members: string[] } | null,
  albumRows: new Map<number, Record<string, unknown>>(),
  trackRows: new Map<number, Record<string, unknown>>(),
  albumByMbid: null as Record<string, unknown> | null,
  ids: { artist: 10, album: 21, track: 31 },
  offerResult: true,
  hasRoom: false,
  imageId: "image-1",
  remoteImageId: "remote-1",
  findArtist: null as unknown,
  findAlbum: null as unknown,
  findTrack: null as unknown,
  corrections: { artist: "", album: null as string | null, artistMbid: null as string | null },
  isStaff: false,
  mbdbReleaseGroup: null as string | null,
  mbLocal: false,
  spotifyResting: false,
  src: {
    artist: { value: null as unknown, error: null as unknown },
    album: { value: null as unknown, error: null as unknown },
    track: { value: null as unknown, error: null as unknown },
    discography: { value: [] as unknown, error: null as unknown },
    trackList: { value: [] as unknown, error: null as unknown },
    spotifyId: { value: null as unknown, error: null as unknown },
    spArtist: { value: null as unknown, error: null as unknown },
    spAlbum: { value: null as unknown, error: null as unknown },
    spTrackList: { value: [] as unknown, error: null as unknown },
    spTrack: { value: null as unknown, error: null as unknown },
    lfArtist: { value: null as unknown, error: null as unknown },
    lfAlbum: { value: null as unknown, error: null as unknown },
    lfTrack: { value: null as unknown, error: null as unknown },
    coverArt: { value: null as unknown, error: null as unknown },
  },
  img: {
    convertError: null as unknown,
    saveError: null as unknown,
    remoteError: null as unknown,
  },
  singles: 0,
};

class HttpError extends Error {
  constructor(
    public status: number,
    public key: string,
    public retryAfter = 0,
    public params?: Record<string, unknown>
  ) {
    super(`${status}:${key}`);
  }
}

class Busy extends Error {}

const record = (name: string, ...args: unknown[]) => {
  state.calls.push({ name, args });
};
const calls = (name: string) => state.calls.filter((c) => c.name === name);

const source =
  (name: keyof typeof state.src, display: string = name) =>
  async (...args: unknown[]) => {
    record(display, ...args);
    const entry = state.src[name];
    if (entry.error) throw entry.error;
    return entry.value;
  };

mock.module("../http", () => ({ HttpError }));
mock.module("../corrections/service", () => ({
  correct: (artist: string) => {
    record("correct", artist);
    return { artist: state.corrections.artist };
  },
  mbidOfArtist: () => state.corrections.artistMbid,
  mbidOfAlbum: () => state.corrections.album,
}));
mock.module("../images/gallery", () => ({
  hasRoom: async (kind: string, id: number) => {
    record("hasRoom", kind, id);
    return state.hasRoom;
  },
  offer: async (kind: string, id: number, imageId: string) => {
    record("offer", kind, id, imageId);
    return state.offerResult;
  },
}));
mock.module("../images/repo", () => ({
  saveImage: async (img: unknown) => {
    record("saveImage", img);
    if (state.img.saveError) throw state.img.saveError;
    return state.imageId;
  },
  saveRemoteArt: async (id: string, url: string) => {
    record("saveRemoteArt", id, url);
  },
  saveRemoteImage: async (url: string, width: number | null, height: number | null) => {
    record("saveRemoteImage", url, width, height);
    if (state.img.remoteError) throw state.img.remoteError;
    return state.remoteImageId;
  },
}));
mock.module("../images/process", () => ({
  convert: async (bytes: Uint8Array) => {
    record("convert", bytes);
    if (state.img.convertError) throw state.img.convertError;
    return { width: 1, height: 1, large: bytes, small: bytes };
  },
}));
mock.module("../kv", () => ({
  attempt: async (key: string) => {
    state.attempts.push(key);
    return state.attemptResult;
  },
  exclusive: async (name: string, ttl: number, job: () => Promise<unknown>) => {
    record("exclusive", name, ttl);
    if (state.exclusiveMiss) return null;
    return job();
  },
  getJson: async (key: string) => {
    record("getJson", key);
    if (key === state.kvErrorKey && state.kvError) {
      const error = state.kvError;
      state.kvError = null;
      throw error;
    }
    return state.kv.get(key) ?? null;
  },
  setAdd: async (key: string, members: string[], cap: number) => {
    record("setAdd", key, members, cap);
    if (key === "meta-wanted") for (const m of members) state.wanted.add(m);
  },
  setJson: async (key: string, value: unknown, ttl: number) => {
    state.sets.push({ key, value, ttl });
    state.kv.set(key, value);
  },
  setClaim: async (key: string, n: number) => {
    if (state.wantedBatch) return state.wantedBatch;
    const members = [...state.wanted].slice(0, n);
    if (!members.length) return null;
    for (const m of members) state.wanted.delete(m);
    state.wantedBatch = { token: `t${key}`, members };
    return state.wantedBatch;
  },
  setFinish: async (_key: string, batch: { token: string }) => {
    if (state.wantedBatch?.token !== batch.token) throw new Error("Set batch changed");
    state.wantedBatch = null;
  },
}));
mock.module("../realtime", () => ({
  listeningChanged: (...args: unknown[]) => record("listeningChanged", ...args),
}));
mock.module("../site/roles", () => ({
  isStaff: () => state.isStaff,
}));
mock.module("../storage/retry", () => ({
  isTransientS3: () => false,
}));
mock.module("@sentry/bun", () => ({
  captureException: (...args: unknown[]) => record("captureException", ...args),
}));
mock.module("../catalog/repo", () => ({
  findArtist: async (...args: unknown[]) => {
    record("findArtist", ...args);
    return state.findArtist;
  },
  findAlbum: async (...args: unknown[]) => {
    record("findAlbum", ...args);
    return state.findAlbum;
  },
  findTrack: async (...args: unknown[]) => {
    record("findTrack", ...args);
    return state.findTrack;
  },
}));
mock.module("./repo", () => ({
  claim: async (kind: string, id: number, stale: number) => {
    record("claim", kind, id, stale);
    return state.claimKinds.has(kind);
  },
  unclaim: async (...args: unknown[]) => record("unclaim", ...args),
  looked: async (...args: unknown[]) => record("looked", ...args),
  lookupFailed: async (...args: unknown[]) => record("lookupFailed", ...args),
  addArtist: async (...args: unknown[]) => {
    record("addArtist", ...args);
    return state.ids.artist;
  },
  addAlbum: async (...args: unknown[]) => {
    record("addAlbum", ...args);
    return state.ids.album;
  },
  addTrack: async (...args: unknown[]) => {
    record("addTrack", ...args);
    return state.ids.track;
  },
  artistRow: async (id: number) => {
    record("artistRow", id);
    if (state.artistRowError && !state.artistRows.has(id)) throw state.artistRowError;
    return (state.artistRows.get(id) ?? null) as never;
  },
  albumRow: async (id: number) => {
    record("albumRow", id);
    return (state.albumRows.get(id) ?? null) as never;
  },
  trackRow: async (id: number) => {
    record("trackRow", id);
    return (state.trackRows.get(id) ?? null) as never;
  },
  setArtist: async (...args: unknown[]) => {
    record("setArtist", ...args);
    return true;
  },
  setAlbum: async (...args: unknown[]) => {
    record("setAlbum", ...args);
  },
  setTrack: async (...args: unknown[]) => {
    record("setTrack", ...args);
  },
  addDiscography: async (...args: unknown[]) => {
    record("addDiscography", ...args);
    return 0;
  },
  albumByMbid: async (...args: unknown[]) => {
    record("albumByMbid", ...args);
    return state.albumByMbid as never;
  },
  attachTrack: async (...args: unknown[]) => record("attachTrack", ...args),
  setTrackList: async (...args: unknown[]) => record("setTrackList", ...args),
  trackAlbumCover: async (id: number) => {
    record("trackAlbumCover", id);
    return { imageId: null } as never;
  },
  borrowBaseCover: async (...args: unknown[]) => {
    record("borrowBaseCover", ...args);
    return false;
  },
  coverless: async (...args: unknown[]) => {
    record("coverless", ...args);
    return [];
  },
  albumRows: async (...args: unknown[]) => {
    record("albumRows", ...args);
    return [];
  },
  trackRows: async (...args: unknown[]) => {
    record("trackRows", ...args);
    return [];
  },
  artistNames: async (...args: unknown[]) => {
    record("artistNames", ...args);
    return new Map();
  },
  catalogueCopyPicture: async (...args: unknown[]) => {
    record("catalogueCopyPicture", ...args);
    if (state.copyFailing.has(args[1] as string)) throw new Error(`copy failed for ${args[1]}`);
    return null;
  },
  picturelessArtists: async (after: number, limit: number) => {
    record("picturelessArtists", after, limit);
    return state.pictureless.filter((a) => a.id > after).slice(0, limit);
  },
  picturelessArtistsById: async (ids: number[]) => {
    record("picturelessArtistsById", ids);
    return state.pictureless.filter((a) => ids.includes(a.id));
  },
  spotifyAnswered: async (...args: unknown[]) => record("spotifyAnswered", ...args),
  lastfmAnswered: async (...args: unknown[]) => record("lastfmAnswered", ...args),
  wikidataAnswered: async (...args: unknown[]) => record("wikidataAnswered", ...args),
  unlookedBatch: async (...args: unknown[]) => {
    record("unlookedBatch", ...args);
    return [];
  },
  spotifyDueArtists: async (...args: unknown[]) => {
    record("spotifyDueArtists", ...args);
    return [];
  },
  spotifyDueAlbums: async (...args: unknown[]) => {
    record("spotifyDueAlbums", ...args);
    return [];
  },
  spotifyDueTracks: async (...args: unknown[]) => {
    record("spotifyDueTracks", ...args);
    return [];
  },
  lastfmDueAlbums: async (...args: unknown[]) => {
    record("lastfmDueAlbums", ...args);
    return [];
  },
  lastfmDueTracks: async (...args: unknown[]) => {
    record("lastfmDueTracks", ...args);
    return [];
  },
  wikidataDueArtists: async (...args: unknown[]) => {
    record("wikidataDueArtists", ...args);
    return [];
  },
}));
mock.module("./sources", () => ({
  Busy,
  inSpareTime: <T>(job: () => Promise<T>) => job(),
  mbLocal: () => state.mbLocal,
  spotifyResting: async () => state.spotifyResting,
  mbArtist: source("artist", "mbArtist"),
  mbAlbum: source("album", "mbAlbum"),
  mbTrack: source("track", "mbTrack"),
  mbDiscography: source("discography", "mbDiscography"),
  mbTrackList: source("trackList", "mbTrackList"),
  mbSpotifyId: source("spotifyId", "mbSpotifyId"),
  spArtist: source("spArtist"),
  spAlbum: source("spAlbum"),
  spTrackList: source("spTrackList"),
  spTrack: source("spTrack"),
  lfArtist: source("lfArtist"),
  lfAlbum: source("lfAlbum"),
  lfTrack: source("lfTrack"),
  coverArt: source("coverArt"),
}));
mock.module("./mbdb", () => ({
  releaseGroupOf: async (mbid: string) => {
    record("releaseGroupOf", mbid);
    return state.mbdbReleaseGroup;
  },
}));
mock.module("./singles", () => ({
  singlesBackfill: async () => {
    state.singles++;
  },
}));
mock.module("./wanted", () => ({ WANTED: "meta-wanted" }));

const service = await import("./service");

const viewer = (overrides: Record<string, unknown> = {}) =>
  ({
    id: 1,
    username: "listener",
    emailVerifiedAt: 1,
    banned: false,
    suspended: false,
    isAdmin: false,
    role: "user",
    ...overrides,
  }) as unknown as Viewer;

const missed = () => new HttpError(404, "notFound");

const rows = {
  artist: (overrides: Record<string, unknown> = {}) => ({
    id: 10,
    name: "Artist",
    nameNorm: "artist",
    disambig: "",
    imageId: "picture",
    mbid: "mbid-1",
    spotifyId: null,
    metaAt: null,
    spAt: null,
    wdAt: null,
    ...overrides,
  }),
  album: (overrides: Record<string, unknown> = {}) => ({
    id: 21,
    artistId: 10,
    title: "Album",
    titleNorm: "album",
    releaseDate: null,
    imageId: "picture",
    mbid: null,
    releaseType: null,
    tracklistLocked: false,
    metaAt: null,
    coverAt: null,
    spAt: null,
    lfAt: null,
    ...overrides,
  }),
  track: (overrides: Record<string, unknown> = {}) => ({
    id: 31,
    artistId: 10,
    title: "Song",
    duration: 200,
    albumId: 21,
    metaAt: null,
    lfAt: null,
    spAt: null,
    ...overrides,
  }),
};

const settle = async () => {
  for (let i = 0; i < 20; i++) await Bun.sleep(1);
};

beforeEach(() => {
  state.calls = [];
  state.kv.clear();
  state.kvErrorKey = null;
  state.kvError = null;
  state.sets = [];
  state.attempts = [];
  state.attemptResult = true;
  state.exclusiveMiss = false;
  state.claimKinds = new Set(["artist", "album", "track"]);
  state.artistRows.clear();
  state.artistRowError = null;
  state.pictureless = [];
  state.copyFailing = new Set();
  state.wanted = new Set();
  state.wantedBatch = null;
  state.albumRows.clear();
  state.trackRows.clear();
  state.albumByMbid = null;
  state.ids = { artist: 10, album: 21, track: 31 };
  state.offerResult = true;
  state.hasRoom = false;
  state.imageId = "image-1";
  state.remoteImageId = "remote-1";
  state.findArtist = null;
  state.findAlbum = null;
  state.findTrack = null;
  state.corrections = { artist: "", album: null, artistMbid: null };
  state.isStaff = false;
  state.mbdbReleaseGroup = null;
  state.mbLocal = false;
  state.spotifyResting = false;
  state.singles = 0;
  state.img = { convertError: null, saveError: null, remoteError: null };
  for (const entry of Object.values(state.src)) {
    entry.error = null;
  }
  state.src.trackList.value = [];
  state.src.discography.value = [];
  state.src.spTrackList.value = [];
  state.src.artist.value = null;
  state.src.album.value = null;
  state.src.track.value = null;
  state.src.spotifyId.value = null;
  state.src.spArtist.value = null;
  state.src.spAlbum.value = null;
  state.src.spTrack.value = null;
  state.src.lfArtist.value = null;
  state.src.lfAlbum.value = null;
  state.src.lfTrack.value = null;
  state.src.coverArt.value = null;
});

const originalSetTimeout = globalThis.setTimeout;
const originalClearTimeout = globalThis.clearTimeout;
const originalSetInterval = globalThis.setInterval;
const originalClearInterval = globalThis.clearInterval;

afterAll(() => {
  globalThis.setTimeout = originalSetTimeout;
  globalThis.clearTimeout = originalClearTimeout;
  globalThis.setInterval = originalSetInterval;
  globalThis.clearInterval = originalClearInterval;
});

test("aliasOf reads a stored alias and caches the answer briefly", async () => {
  state.kv.set("meta-alias:artist:the beatles", ["The Beatles"]);

  expect(await service.aliasOf("artist", ["The Beatles"])).toEqual(["The Beatles"]);
  expect(await service.aliasOf("artist", ["The Beatles"])).toEqual(["The Beatles"]);
  expect(calls("getJson")).toHaveLength(1);

  expect(await service.aliasOf("artist", ["Other"])).toBeNull();
  expect(calls("getJson")).toHaveLength(2);
});

test("aliasOf drops a failed read so the next call tries again", async () => {
  state.kvErrorKey = "meta-alias:album:artist\nalbum";
  state.kvError = new Error("kv down");
  state.kv.set("meta-alias:album:artist\nalbum", ["Artist", "Album"]);

  await expect(service.aliasOf("album", ["Artist", "Album"])).rejects.toThrow("kv down");
  expect(await service.aliasOf("album", ["Artist", "Album"])).toEqual(["Artist", "Album"]);
});

test("artistOrImport files an artist found in MusicBrainz", async () => {
  state.src.artist.value = { mbid: "mbid-1", name: "The Beatles" };
  state.artistRows.set(10, rows.artist({ name: "The Beatles", nameNorm: "the beatles" }));

  const result = await service.artistOrImport("Beatles", viewer(), async () => {
    throw missed();
  });

  expect(result).toEqual(state.artistRows.get(10) as never);
  expect(calls("addArtist")[0]!.args).toEqual(["The Beatles", "mbid-1"]);
  expect(calls("setArtist")[0]!.args[0]).toBe(10);
  expect(calls("setArtist")[0]!.args[1]).toMatchObject({ metaAt: expect.any(Number) });
  expect(calls("addDiscography")[0]!.args).toEqual([10, []]);
  expect(state.sets).toContainEqual({
    key: "meta-alias:artist:beatles",
    value: ["The Beatles"],
    ttl: MONTH * 1000,
  });
});

test("artistOrImport files a Spotify artist and offers its picture", async () => {
  state.src.spArtist.value = {
    id: "sp-1",
    name: "Spotify Artist",
    picture: { url: "https://images.test/artist.jpg", width: 640, height: 640 },
  };
  state.artistRows.set(
    10,
    rows.artist({
      name: "Spotify Artist",
      nameNorm: "spotify artist",
      mbid: null,
      imageId: null,
      spotifyId: "sp-1",
    })
  );

  const result = await service.artistOrImport("Spotify Artist", viewer(), async () => {
    throw missed();
  });

  expect(result).toEqual(state.artistRows.get(10) as never);
  expect(calls("addArtist")[0]!.args).toEqual(["Spotify Artist", undefined]);
  expect(calls("setArtist")[0]!.args[1]).toMatchObject({ spotifyId: "sp-1", metaAt: expect.any(Number) });
  expect(calls("saveRemoteImage")[0]!.args).toEqual(["https://images.test/artist.jpg", 640, 640]);
  expect(calls("offer")[0]!.args).toEqual(["artist", 10, "remote-1"]);
  expect(calls("spotifyAnswered")[0]!.args).toEqual(["artist", 10]);
});

test("artistOrImport uses a corrected MusicBrainz id for an artist that was already named", async () => {
  state.src.spArtist.value = { id: "sp-1", name: "Artist", picture: null };
  state.corrections.artistMbid = "corrected-mbid";
  state.src.discography.value = [{ mbid: "mbid-2", title: "First", date: "2000", type: "Album" }];
  state.artistRows.set(10, rows.artist({ name: "Artist", nameNorm: "artist", mbid: null }));

  await service.artistOrImport("Artist", viewer(), async () => {
    throw missed();
  });

  expect(
    calls("setArtist").some((c) => c.args[1] && (c.args[1] as Record<string, unknown>).mbid === "corrected-mbid")
  ).toBe(true);
  expect(calls("mbDiscography")[0]!.args).toEqual(["corrected-mbid"]);
  expect(calls("addDiscography")[0]!.args[1]).toEqual([
    { mbid: "mbid-2", title: "First", date: "2000", type: "Album" },
  ]);
});

test("artistOrImport refuses to import for a viewer who may not look up", async () => {
  const error = missed();

  await expect(
    service.artistOrImport("Artist", viewer({ emailVerifiedAt: null }), async () => {
      throw error;
    })
  ).rejects.toBe(error);

  expect(calls("addArtist")).toHaveLength(0);
  expect(calls("mbArtist")).toHaveLength(0);
});

test("staff may import without a verified email", async () => {
  state.isStaff = true;
  state.src.artist.value = { mbid: "mbid-1", name: "Artist" };
  state.artistRows.set(10, rows.artist({ name: "Artist", nameNorm: "artist" }));

  await service.artistOrImport("Artist", viewer({ emailVerifiedAt: null }), async () => {
    throw missed();
  });

  expect(calls("addArtist")).toHaveLength(1);
});

test("a failed import lookup is captured and the original 404 surfaces", async () => {
  state.src.artist.error = new Error("source down");

  await expect(
    service.artistOrImport("Artist", viewer(), async () => {
      throw missed();
    })
  ).rejects.toMatchObject({ status: 404 });

  expect(calls("captureException")[0]!.args[0]).toBe(state.src.artist.error);
  expect(calls("addArtist")).toHaveLength(0);
});

test("albumOrImport files a MusicBrainz album, its track list and a Last.fm cover", async () => {
  state.corrections.artist = "Artist";
  state.src.album.value = {
    mbid: "mbid-album",
    title: "Album",
    artist: "Artist",
    date: "2001-01-01",
    type: "Album",
  };
  state.src.trackList.value = [];
  state.src.lfAlbum.value = {
    title: "Album",
    artist: "Artist",
    mbid: null,
    picture: { url: "https://images.test/cover.jpg", width: 600, height: 600 },
    tracks: [{ title: "One", seconds: 200 }],
  };
  state.hasRoom = true;
  state.albumRows.set(21, rows.album({ imageId: null }));
  state.findAlbum = { id: 21, title: "Album", artist: "Artist" };

  const result = await service.albumOrImport("Artist", "Album", viewer(), async () => {
    throw missed();
  });

  expect(result).toBe(state.findAlbum as never);
  expect(calls("mbAlbum")[0]!.args).toEqual(["Artist", "Album"]);
  expect(calls("addAlbum")[0]!.args).toEqual([10, "Album", "2001-01-01"]);
  expect(calls("setTrackList")[0]!.args).toEqual([21, 10, [{ title: "One", seconds: 200 }]]);
  expect(calls("coverArt")[0]!.args).toEqual(["mbid-album", "release-group"]);
  expect(calls("lastfmAnswered")[0]!.args).toEqual(["album", 21]);
  expect(calls("saveRemoteImage")[0]!.args).toEqual(["https://images.test/cover.jpg", 600, 600]);
  expect(calls("offer")[0]!.args).toEqual(["album", 21, "remote-1"]);
  expect(calls("findAlbum")[0]!.args).toEqual(["Artist", "Album"]);
});

test("albumOrImport stores a cover from the Cover Art Archive", async () => {
  state.src.album.value = {
    mbid: "mbid-album",
    title: "Album",
    artist: "Artist",
    date: "2001-01-01",
    type: "Album",
  };
  state.src.coverArt.value = new Uint8Array([1, 2, 3]);
  state.hasRoom = true;
  state.albumRows.set(21, rows.album({ imageId: null }));
  state.findAlbum = { id: 21, title: "Album", artist: "Artist" };

  await service.albumOrImport("Artist", "Album", viewer(), async () => {
    throw missed();
  });

  expect(calls("convert")[0]!.args[0]).toEqual(new Uint8Array([1, 2, 3]));
  expect(calls("saveImage")[0]!.args[0]).toEqual({
    width: 1,
    height: 1,
    large: expect.any(Uint8Array),
    small: expect.any(Uint8Array),
  });
  expect(calls("offer")[0]!.args).toEqual(["album", 21, "image-1"]);
  expect(calls("saveRemoteImage")).toHaveLength(0);
});

test("albumOrImport pauses covers when storage is full", async () => {
  state.src.album.value = {
    mbid: "mbid-album",
    title: "Album",
    artist: "Artist",
    date: "2001-01-01",
    type: "Album",
  };
  state.src.coverArt.value = new Uint8Array([1, 2, 3]);
  state.img.convertError = new HttpError(503, "pictureUploadsPausedNow");
  state.hasRoom = true;
  state.albumRows.set(21, rows.album({ imageId: null }));
  state.findAlbum = { id: 21, title: "Album", artist: "Artist" };

  await service.albumOrImport("Artist", "Album", viewer(), async () => {
    throw missed();
  });

  expect(state.sets).toContainEqual({ key: "meta-pause:covers", value: 1, ttl: 3_600_000 });
  expect(calls("setAlbum").some((c) => c.args[1] && (c.args[1] as Record<string, unknown>).coverAt === null)).toBe(
    true
  );
  expect(calls("saveImage")).toHaveLength(0);
});

test("albumOrImport falls back to Spotify and its track list", async () => {
  state.src.spAlbum.value = {
    id: "sp-album",
    title: "Album",
    artist: "Artist",
    date: "2002-02-02",
    picture: null,
  };
  state.src.spTrackList.value = [{ title: "One", seconds: 200 }];
  state.hasRoom = false;
  state.albumRows.set(21, rows.album({ imageId: null }));
  state.findAlbum = { id: 21, title: "Album", artist: "Artist" };

  await service.albumOrImport("Artist", "Album", viewer(), async () => {
    throw missed();
  });

  expect(calls("spAlbum")[0]!.args).toEqual(["Artist", "Album"]);
  expect(calls("spTrackList")[0]!.args).toEqual(["sp-album"]);
  expect(calls("addAlbum")[0]!.args).toEqual([10, "Album", "2002-02-02"]);
  expect(calls("setTrackList")[0]!.args).toEqual([21, 10, [{ title: "One", seconds: 200 }]]);
  expect(calls("hasRoom")).toHaveLength(1);
});

test("albumOrImport records a miss when neither source knows the album", async () => {
  const error = missed();

  await expect(
    service.albumOrImport("Artist", "Album", viewer(), async () => {
      throw error;
    })
  ).rejects.toBe(error);

  expect(state.sets).toContainEqual({
    key: "meta-miss:album:artist\nalbum",
    value: 1,
    ttl: 86_400_000,
  });
  expect(calls("addArtist")).toHaveLength(0);
});

test("albumOrImport does not import when the viewer has no lookup quota", async () => {
  state.attemptResult = false;

  await expect(
    service.albumOrImport("Artist", "Album", viewer(), async () => {
      throw missed();
    })
  ).rejects.toMatchObject({ status: 404 });

  expect(calls("mbAlbum")).toHaveLength(0);
  expect(state.sets.some((s) => s.key.startsWith("meta-miss:album:"))).toBe(false);
});

test("trackOrImport files a MusicBrainz track on its existing album", async () => {
  state.src.track.value = {
    title: "Song",
    artist: "Artist",
    seconds: 200,
    album: { mbid: "mbid-album", title: "Album", artist: "Artist", date: "2001-01-01", type: "Album" },
  };
  state.albumByMbid = { id: 21 };
  state.claimKinds = new Set();
  state.trackRows.set(31, rows.track({ albumId: null }));
  state.findTrack = { id: 31, title: "Song" };

  const result = await service.trackOrImport("Artist", "Song", viewer(), async () => {
    throw missed();
  });

  expect(result).toBe(state.findTrack as never);
  expect(calls("addTrack")[0]!.args).toEqual([10, "Song", 200]);
  expect(calls("setTrack")[0]!.args).toEqual([31, { metaAt: expect.any(Number) }]);
  expect(calls("albumByMbid")[0]!.args).toEqual([10, "mbid-album"]);
  expect(calls("attachTrack")[0]!.args).toEqual([31, 21]);
  expect(calls("spTrack")).toHaveLength(0);
});

test("trackOrImport falls back to Spotify for the duration and album", async () => {
  state.src.spTrack.value = {
    title: "Song",
    artist: "Artist",
    seconds: 215,
    album: { id: "sp-album", title: "Album", artist: "Artist", date: "2002-02-02", picture: null },
  };
  state.claimKinds = new Set();
  state.trackRows.set(31, rows.track({ albumId: null, duration: 0 }));
  state.findTrack = { id: 31, title: "Song" };

  await service.trackOrImport("Artist", "Song", viewer(), async () => {
    throw missed();
  });

  expect(calls("spTrack")[0]!.args).toEqual(["Artist", "Song"]);
  expect(calls("addTrack")[0]!.args).toEqual([10, "Song", 215]);
  expect(calls("addAlbum")[0]!.args).toEqual([10, "Album", "2002-02-02"]);
  expect(calls("attachTrack")[0]!.args).toEqual([31, 21]);
});

test("trackOrImport records a miss when every source misses", async () => {
  const error = missed();

  await expect(
    service.trackOrImport("Artist", "Song", viewer(), async () => {
      throw error;
    })
  ).rejects.toBe(error);

  expect(calls("spTrack")).toHaveLength(1);
  expect(state.sets).toContainEqual({
    key: "meta-miss:track:artist\nsong",
    value: 1,
    ttl: 86_400_000,
  });
});

test("refresh does nothing for a viewer who may not look up", async () => {
  service.refresh(viewer({ banned: true }), "artist", rows.artist() as never);
  await Bun.sleep(5);

  expect(calls("exclusive")).toHaveLength(0);
  expect(calls("claim")).toHaveLength(0);
});

test("refresh skips an entry that was looked up recently", async () => {
  await Bun.sleep(0);
  service.refresh(viewer(), "artist", { id: 10, metaAt: Math.floor(Date.now() / 1000) } as never);
  await Bun.sleep(5);

  expect(calls("exclusive")).toHaveLength(0);
});

test("refresh claims a stale entry and cools down afterwards", async () => {
  state.artistRows.set(10, rows.artist());
  service.refresh(viewer(), "artist", { id: 10, metaAt: 1 } as never);
  await settle();

  expect(calls("exclusive")[0]!.args).toEqual(["meta-refresh:artist:10", 30_000]);
  expect(calls("claim")[0]!.args[0]).toBe("artist");
  expect(state.sets).toContainEqual({ key: "meta-refresh:artist:10", value: 1, ttl: 60_000 });
});

test("a claimed lookup counts as fresh only once it finishes", async () => {
  state.artistRows.set(10, rows.artist());
  service.refresh(viewer(), "artist", { id: 10, metaAt: 1 } as never);
  await settle();

  expect(calls("looked").map((c) => c.args)).toEqual([["artist", 10]]);
  expect(calls("lookupFailed")).toHaveLength(0);
});

test("an unexplained lookup failure is retried long before the freshness window ends", async () => {
  state.artistRowError = new Error("connection reset mid-lookup");
  service.refresh(viewer(), "artist", { id: 10, metaAt: 1 } as never);
  await settle();

  expect(calls("lookupFailed").map((c) => c.args)).toEqual([["artist", 10, 30 * 86_400]]);
  expect(calls("looked")).toHaveLength(0);
});

test("wanted work survives an interrupted round and a failed item is requeued with backoff", async () => {
  state.wanted = new Set(["artist:1", "artist:2"]);
  state.artistRows.set(1, rows.artist({ id: 1 }));
  state.artistRowError = new Error("storage hiccup");

  // a worker that died after dequeuing leaves its batch in flight; the next round gets the same keys
  const { setClaim } = await import("../kv");
  const lost = await setClaim("meta-wanted", 40);
  expect(lost?.members).toEqual(["artist:1", "artist:2"]);

  await service.fillAllWanted(Math.floor(Date.now() / 1000) - 30 * 86_400);
  expect(state.wantedBatch).toBeNull();
  expect([...state.wanted]).toEqual(["artist:2"]);
  expect(calls("looked").map((c) => c.args)).toEqual([["artist", 1]]);
  const failures = state.kv.get("meta-wanted-failures") as Record<string, { attempts: number; at: number }>;
  expect(failures["artist:2"]!.attempts).toBe(1);
  expect(failures["artist:2"]!.at).toBeGreaterThan(Date.now());

  // still backing off: requeued without another attempt, and the finished key is not repeated
  const rowsRead = calls("artistRow").length;
  await service.fillAllWanted(Math.floor(Date.now() / 1000) - 30 * 86_400);
  expect(calls("artistRow")).toHaveLength(rowsRead);
  expect([...state.wanted]).toEqual(["artist:2"]);
  expect(calls("looked")).toHaveLength(1);
});

test("catalogue-copy backfill moves past a failing artist and retries it on its own", async () => {
  state.pictureless = Array.from({ length: 150 }, (_, i) => ({ id: i + 1, name: `Artist ${i + 1}`, spotifyId: null }));
  state.copyFailing = new Set(["Artist 1"]);

  await service.catalogueCopyBackfill();
  expect(state.kv.get("catalogue-copy-after")).toBe(100);
  const retry = state.kv.get("catalogue-copy-retry") as Record<string, { attempts: number; at: number }>;
  expect(Object.keys(retry)).toEqual(["1"]);
  expect(retry["1"]!.attempts).toBe(1);

  await service.catalogueCopyBackfill();
  expect(state.kv.get("catalogue-copy-after")).toBe(150);
  const names = calls("catalogueCopyPicture").map((c) => c.args[1]);
  expect(names.filter((n) => n === "Artist 1")).toHaveLength(1);
  expect(names).toContain("Artist 150");

  retry["1"]!.at = 0;
  state.copyFailing.clear();
  await service.catalogueCopyBackfill();
  expect(calls("picturelessArtistsById").at(-1)!.args).toEqual([[1]]);
  expect(state.kv.get("catalogue-copy-retry")).toEqual({});
});

test("refresh stops when another process already holds the cooldown", async () => {
  state.kv.set("meta-refresh:artist:10", 1);
  service.refresh(viewer(), "artist", { id: 10, metaAt: 1 } as never);
  await settle();

  expect(calls("claim")).toHaveLength(0);
});

test("coverNowPlaying debounces per listener", async () => {
  const timers: { id: number; job: () => void }[] = [];
  const cleared: unknown[] = [];
  let next = 1;
  globalThis.setTimeout = ((job: () => void) => {
    const id = next++;
    timers.push({ id, job });
    return id;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((id: unknown) => {
    cleared.push(id);
  }) as typeof clearTimeout;

  service.coverNowPlaying(1, 5);
  service.coverNowPlaying(1, 6);

  expect(timers).toHaveLength(2);
  expect(cleared).toEqual([undefined, 1]);
});

test("startMetadata replaces the running intervals instead of stacking them", () => {
  const timers: { id: number; job: () => void; ms: number }[] = [];
  const cleared: unknown[] = [];
  let next = 100;
  globalThis.setInterval = ((job: () => void, ms: number) => {
    const id = next++;
    timers.push({ id, job, ms });
    return id;
  }) as unknown as typeof setInterval;
  globalThis.clearInterval = ((id: unknown) => {
    cleared.push(id);
  }) as typeof clearInterval;

  const g = globalThis as {
    __spinMetadata?: unknown;
    __spinCatalogueCopy?: unknown;
  };
  g.__spinMetadata = 7;
  g.__spinCatalogueCopy = 8;

  service.startMetadata();

  expect(cleared).toEqual([7, 8]);
  expect(timers.map((t) => t.ms)).toEqual([20_000, 75_000]);
  expect(g.__spinMetadata).toBe(100);
  expect(g.__spinCatalogueCopy).toBe(101);

  delete g.__spinMetadata;
  delete g.__spinCatalogueCopy;
});
