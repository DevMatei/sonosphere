import { beforeEach, expect, mock, test } from "bun:test";
import { now } from "../util";
import type { Raw } from "./store";

const MBID_ARTIST = "11111111-1111-4111-8111-111111111111";
const MBID_ALBUM = "22222222-2222-4222-8222-222222222222";

const empty = (): Raw => ({
  artist: {},
  albumTrack: {},
  combined: {},
  redirects: {},
  mbArtists: {},
  mbAlbums: {},
  at: now(),
});

const state = {
  saved: null as Raw | null,
  downloads: 0,
  download: null as ((previous: Raw | null, onError: (source: string, error: unknown) => void) => Promise<Raw>) | null,
  exclusive: true,
  result: { fixed: 1, renamed: 2, clashes: 3 },
  sweepCalls: [] as unknown[],
  status: null as ((result: { fixed: number; renamed: number; clashes: number }) => string) | null,
  captures: [] as unknown[],
  applied: null as string | null,
};

process.env.CORRECTIONS = "1";

mock.module("../kv", () => ({
  exclusive: async (_key: string, _ttl: number, fn: () => Promise<unknown>) => (state.exclusive ? fn() : null),
}));
mock.module("@sentry/bun", () => ({
  captureException: (error: unknown) => state.captures.push(error),
}));
mock.module("./store", () => ({
  SOURCES: ["artist", "albumTrack", "combined", "redirects", "mbArtists", "mbAlbums"],
  readSaved: () => state.saved,
  save: (raw: Raw) => {
    state.saved = raw;
  },
  download: async (previous: Raw | null, onError: (source: string, error: unknown) => void) => {
    state.downloads++;
    if (!state.download) throw new Error("unexpected download");
    return state.download(previous, onError);
  },
}));
mock.module("./repo", () => ({
  applied: async () => state.applied,
  sweep: async (renames: unknown, status: (result: { fixed: number; renamed: number; clashes: number }) => string) => {
    state.sweepCalls.push(renames);
    state.status = status;
    state.applied = status(state.result);
    return state.result;
  },
}));

const service = await import("./service");

function fullRaw(patch: Partial<Raw> = {}): Raw {
  return { ...empty(), ...patch };
}

beforeEach(() => {
  state.saved = null;
  state.downloads = 0;
  state.download = null;
  state.exclusive = true;
  state.result = { fixed: 1, renamed: 2, clashes: 3 };
  state.sweepCalls = [];
  state.status = null;
  state.captures = [];
  state.applied = null;
});

test("without loaded data, names pass through unchanged", () => {
  expect(service.correct("AC/DC", "Back In Black", "Album")).toEqual({
    artist: "AC/DC",
    track: "Back In Black",
    album: "Album",
  });
  expect(service.mbidOfArtist("AC/DC")).toBe("");
  expect(service.mbidOfAlbum("AC/DC", "Album")).toBe("");
});

test("saved corrections fix capitals, move combined artists and rewrite titles", async () => {
  state.saved = fullRaw({
    artist: {
      version: "1",
      "ac/dc": "AC/DC",
      "the beatles": "The Beatles",
    },
    combined: {
      version: "1",
      "bob marley;the wailers": "Bob Marley & The Wailers",
    },
    albumTrack: {
      "AC/DC": {
        version: "1",
        "back in black": "Back in Black",
        "old title": "New Title",
      },
    },
    mbArtists: { "ac/dc": MBID_ARTIST },
    mbAlbums: { "AC/DC": { version: "1", "Back in Black": { id: MBID_ALBUM } } },
  });

  expect(await service.syncCorrections()).toEqual({ fixed: 1, renamed: 2, clashes: 3 });
  expect(state.downloads).toBe(0);
  expect(state.sweepCalls).toHaveLength(1);

  expect(service.correct("ac/dc", "back in black", "Back In Black")).toEqual({
    artist: "AC/DC",
    track: "Back in Black",
    album: "Back in Black",
  });
  expect(service.correct("Bob Marley and The Wailers", "x")).toEqual({
    artist: "Bob Marley & The Wailers",
    track: "x",
    album: "",
  });
  expect(service.correct("the beatles", "old title")).toEqual({
    artist: "The Beatles",
    track: "old title",
    album: "",
  });
  expect(service.mbidOfArtist("AC/DC")).toBe(MBID_ARTIST);
  expect(service.mbidOfArtist("ac/dc")).toBe(MBID_ARTIST);
  expect(service.mbidOfAlbum("AC/DC", "Back In Black")).toBe(MBID_ALBUM);
});

test("album redirects and artist renames are applied", async () => {
  state.saved = fullRaw({
    redirects: {
      "old artist": {
        version: "1",
        "old album": { artist: "Old Artist", album: "New Album" },
      },
      "other artist": {
        version: "1",
        _: "New Artist",
      },
    },
  });

  await service.syncCorrections();

  expect(service.correct("Old Artist", "Track", "Old Album")).toEqual({
    artist: "Old Artist",
    track: "Track",
    album: "New Album",
  });
  expect(service.correct("Other Artist", "Track", "Other Album")).toEqual({
    artist: "New Artist",
    track: "Track",
    album: "Other Album",
  });
});

test("an unchanged rule set skips the sweep", async () => {
  state.saved = fullRaw({ artist: { "ac/dc": "AC/DC" } });

  expect(await service.syncCorrections()).toEqual(state.result);
  expect(state.sweepCalls).toHaveLength(1);

  expect(await service.syncCorrections()).toEqual({ fixed: 0, renamed: 0, clashes: 0 });
  expect(state.sweepCalls).toHaveLength(1);
});

test("an old saved copy is refreshed from the sources and saved", async () => {
  const old = fullRaw({ at: now() - 90_000, artist: { old: "Old" } });
  const fresh = fullRaw({ at: now(), artist: { "new": "New" } });
  state.saved = old;
  state.download = async () => fresh;

  expect(await service.syncCorrections()).toEqual(state.result);
  expect(state.downloads).toBe(1);
  expect(state.saved).toBe(fresh);
  expect(service.correct("new", "t")).toEqual({ artist: "New", track: "t", album: "" });
});

test("a failed refresh keeps the saved copy and reports the source error", async () => {
  const old = fullRaw({ at: now() - 90_000, artist: { old: "Old" } });
  state.saved = old;
  state.download = async (_previous, onError) => {
    onError("artist", new Error("network down"));
    return old;
  };

  expect(await service.syncCorrections()).toEqual(state.result);
  expect(state.downloads).toBe(1);
  expect(state.captures).toHaveLength(1);
  expect(String(state.captures[0])).toContain("network down");
  expect(service.correct("old", "t").artist).toBe("Old");
});

test("an entirely failed download keeps the saved copy", async () => {
  const old = fullRaw({ at: now() - 90_000, artist: { old: "Old" } });
  state.saved = old;
  state.download = async () => {
    throw new Error("all sources down");
  };

  expect(await service.syncCorrections()).toEqual(state.result);
  expect(state.captures).toHaveLength(1);
  expect(String(state.captures[0])).toContain("all sources down");
});

test("without a saved copy, a successful download becomes the saved copy", async () => {
  const fresh = fullRaw({ artist: { "new": "New" } });
  state.download = async () => fresh;

  expect(await service.syncCorrections()).toEqual(state.result);
  expect(state.saved).toBe(fresh);
  expect(service.correct("new", "t").artist).toBe("New");
});

test("no available copy means no sweep", async () => {
  state.download = async () => {
    throw new Error("all sources down");
  };

  expect(await service.syncCorrections()).toBeNull();
  expect(state.sweepCalls).toHaveLength(0);
});

test("another process holding the lock skips the sweep", async () => {
  state.saved = fullRaw({ artist: { "ac/dc": "AC/DC" } });
  state.exclusive = false;

  expect(await service.syncCorrections()).toBeNull();
  expect(state.sweepCalls).toHaveLength(0);
  expect(service.correct("ac/dc", "t").artist).toBe("AC/DC");
});

test("the sweep status records versions and rule counts", async () => {
  state.saved = fullRaw({
    artist: { version: "7", "ac/dc": "AC/DC", "the beatles": "The Beatles" },
    albumTrack: { version: "2", "AC/DC": { version: "2", x: "X" } },
    mbArtists: { "ac/dc": MBID_ARTIST },
  });

  await service.syncCorrections();
  expect(state.status).not.toBeNull();
  const status = JSON.parse(state.status!({ fixed: 4, renamed: 5, clashes: 6 }));
  expect(typeof status.at).toBe("number");
  delete status.at;

  expect(status).toEqual({
    versions: { artist: "7", albumTrack: "2", combined: "", redirects: "", mbArtists: "", mbAlbums: "" },
    fixed: 4,
    renamed: 5,
    clashes: 6,
    rules: { artists: 2, titles: 1, mbids: 1 },
  });
});

test("malformed correction entries are ignored", async () => {
  state.saved = fullRaw({
    artist: {
      "": "Blank",
      "no value": "",
    },
    combined: {
      "one name": "One Name",
      "a;b": "",
    },
    albumTrack: {
      "": { x: "X" },
      Artist: { version: "1" },
    },
    redirects: {
      Artist: {
        Album: { artist: "", album: "Album" },
        Other: { artist: "Artist", album: "" },
      },
    },
    mbArtists: { artist: "not-an-mbid" },
    mbAlbums: { Artist: { Album: { id: "bad" } } },
  });

  await service.syncCorrections();

  expect(service.correct("a;b", "x")).toEqual({ artist: "a;b", track: "x", album: "" });
  expect(service.correct("Artist", "x", "Album")).toEqual({ artist: "Artist", track: "x", album: "Album" });
  expect(service.mbidOfArtist("artist")).toBe("");
  expect(service.mbidOfAlbum("Artist", "Album")).toBe("");
});
