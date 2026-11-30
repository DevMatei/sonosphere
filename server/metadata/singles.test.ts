import { beforeEach, expect, mock, test } from "bun:test";
import { AUTOMATIC_ACTOR } from "../../shared/admin";
import type { Actor } from "../admin/catalogue.repo";

type Call = { name: string; args: unknown[] };

const state = {
  rows: [] as { id: number; mbid: string | null }[],
  local: false,
  types: new Map<string, string>(),
  pairs: [] as { single: number; album: number | null }[],
  albums: new Map<number, { id: number; title: string; artist: string }>(),
  cursor: null as number | null,
  calls: [] as Call[],
  writes: [] as { key: string; value: unknown; ttl: number }[],
  merges: [] as unknown[][],
};

mock.module("../kv", () => ({
  exclusive: async (name: string, ttl: number, job: () => Promise<unknown>) => {
    state.calls.push({ name: "exclusive", args: [name, ttl] });
    return job();
  },
  getJson: async (key: string) => {
    state.calls.push({ name: "getJson", args: [key] });
    return state.cursor;
  },
  setJson: async (key: string, value: unknown, ttl: number) => {
    state.writes.push({ key, value, ttl });
  },
}));
mock.module("../admin/catalogue.repo", () => ({
  catRows: async (kind: string, ids: number[]) => {
    state.calls.push({ name: "catRows", args: [kind, ids] });
    return state.albums;
  },
  describe: (row: { title: string; artist: string }) => `${row.artist} - ${row.title}`,
  merge: async (...args: unknown[]) => {
    state.merges.push(args);
  },
}));
mock.module("./repo", () => ({
  untypedAlbums: async (limit: number) => {
    state.calls.push({ name: "untypedAlbums", args: [limit] });
    return state.rows;
  },
  setReleaseTypes: async (types: Map<number, string>) => {
    state.calls.push({ name: "setReleaseTypes", args: [types] });
  },
  singlesOnAlbums: async (after: number, limit: number) => {
    state.calls.push({ name: "singlesOnAlbums", args: [after, limit] });
    return state.pairs;
  },
}));
mock.module("./sources", () => ({
  mbLocal: () => state.local,
  mbReleaseTypes: async (mbids: string[]) => {
    state.calls.push({ name: "mbReleaseTypes", args: [mbids] });
    return state.types;
  },
}));

const { singlesBackfill } = await import("./singles");

beforeEach(() => {
  state.rows = [];
  state.local = false;
  state.types = new Map();
  state.pairs = [];
  state.albums = new Map();
  state.cursor = null;
  state.calls = [];
  state.writes = [];
  state.merges = [];
});

test("singlesBackfill runs both passes under the singles lock", async () => {
  await singlesBackfill();

  expect(state.calls[0]).toEqual({ name: "exclusive", args: ["metadata-singles", 5 * 60_000] });
});

test("typing reads five untyped albums when MusicBrainz is remote", async () => {
  state.rows = [{ id: 4, mbid: "mb-4" }];
  state.types = new Map([["mb-4", "Album"]]);

  await singlesBackfill();

  expect(state.calls).toContainEqual({ name: "untypedAlbums", args: [5] });
  expect(state.calls).toContainEqual({ name: "mbReleaseTypes", args: [["mb-4"]] });
  expect(state.calls).toContainEqual({ name: "setReleaseTypes", args: [new Map([[4, "album"]])] });
});

test("typing reads more untyped albums when the local copy answers", async () => {
  state.local = true;
  state.rows = [{ id: 9, mbid: "mb-9" }];
  state.types = new Map([["mb-9", "EP"]]);

  await singlesBackfill();

  expect(state.calls).toContainEqual({ name: "untypedAlbums", args: [500] });
  expect(state.calls).toContainEqual({ name: "setReleaseTypes", args: [new Map([[9, "ep"]])] });
});

test("typing stores an empty type for an album MusicBrainz does not know", async () => {
  state.rows = [
    { id: 1, mbid: "known" },
    { id: 2, mbid: "missing" },
  ];
  state.types = new Map([["known", "Single"]]);

  await singlesBackfill();

  expect(state.calls).toContainEqual({
    name: "setReleaseTypes",
    args: [
      new Map([
        [1, "single"],
        [2, ""],
      ]),
    ],
  });
});

test("typing does nothing when no album lacks a type", async () => {
  await singlesBackfill();

  expect(state.calls.some((c) => c.name === "mbReleaseTypes")).toBe(false);
  expect(state.calls.some((c) => c.name === "setReleaseTypes")).toBe(false);
});

test("folding singles merges a single into the album that carries its tracks", async () => {
  state.cursor = 10;
  state.pairs = [{ single: 1, album: 2 }];
  state.albums = new Map([
    [1, { id: 1, title: "Song", artist: "Artist" }],
    [2, { id: 2, title: "Album", artist: "Artist" }],
  ]);

  await singlesBackfill();

  expect(state.calls).toContainEqual({ name: "singlesOnAlbums", args: [10, 20] });
  expect(state.calls).toContainEqual({ name: "catRows", args: ["album", [1, 2]] });
  expect(state.merges).toHaveLength(1);
  const [kind, single, album, actor, event] = state.merges[0]!;
  expect(kind).toBe("album");
  expect(single).toBe(1);
  expect(album).toBe(2);
  expect(actor).toEqual({ id: null, username: AUTOMATIC_ACTOR } satisfies Actor);
  expect((event as () => unknown)()).toEqual({
    action: "catalogue.merge",
    targetType: "album",
    targetId: 2,
    label: "Artist - Song → Artist - Album",
    note: "Single also released on this album",
    data: { source: 1 },
  });
});

test("folding includes the destination ids and skips a pair with no album", async () => {
  state.pairs = [
    { single: 3, album: null },
    { single: 4, album: 5 },
  ];
  state.albums = new Map([
    [3, { id: 3, title: "Single", artist: "Artist" }],
    [4, { id: 4, title: "Other", artist: "Artist" }],
    [5, { id: 5, title: "Album", artist: "Artist" }],
  ]);

  await singlesBackfill();

  expect(state.calls).toContainEqual({ name: "catRows", args: ["album", [3, 4, 5]] });
  expect(state.merges).toHaveLength(1);
});

test("folding skips a pair whose rows are not in the catalogue", async () => {
  state.pairs = [{ single: 1, album: 2 }];
  state.albums = new Map([[1, { id: 1, title: "Song", artist: "Artist" }]]);

  await singlesBackfill();

  expect(state.merges).toHaveLength(0);
});

test("a full batch leaves the cursor on its last single", async () => {
  state.pairs = Array.from({ length: 20 }, (_, i) => ({ single: i + 1, album: null }));

  await singlesBackfill();

  expect(state.writes).toContainEqual({ key: "metadata-singles-after", value: 20, ttl: 86_400_000 });
});

test("a short batch wraps the cursor back to the start", async () => {
  state.cursor = 20;
  state.pairs = [{ single: 21, album: null }];

  await singlesBackfill();

  expect(state.writes).toContainEqual({ key: "metadata-singles-after", value: 0, ttl: 86_400_000 });
});

test("an empty batch still records the wrapped cursor", async () => {
  await singlesBackfill();

  expect(state.writes).toContainEqual({ key: "metadata-singles-after", value: 0, ttl: 86_400_000 });
});
