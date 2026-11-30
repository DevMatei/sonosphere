import { beforeEach, expect, mock, test } from "bun:test";

type Row = Record<string, unknown>;
type Query = { text: string; params: unknown[] };

const state = {
  queue: [] as string[],
  queries: [] as Query[],
  batches: [] as unknown[][],
  byId: {} as Record<string, Row[]>,
  byArtist: {} as Record<string, Row[]>,
  sweep: {} as Record<string, Row[][]>,
  listeners: [] as Row[],
  json: new Map<string, unknown>(),
  sets: [] as { members: string[]; cap: number }[],
  added: undefined as number | undefined,
  rejectBulk: false,
  deletes: 0,
};

const cursor = (pages: Row[][]) => ({
  async *[Symbol.asyncIterator]() {
    for (const page of pages) yield page;
  },
});

const unsafe = (text: string, params: unknown[] = []) => {
  state.queries.push({ text, params });
  const kind = text.includes("FROM artists x") ? "artists" : text.includes("FROM albums x") ? "albums" : "tracks";
  const rows = text.includes("FROM user_albums")
    ? state.listeners
    : text.includes("WHERE x.artist_id")
      ? (state.byArtist[kind] ?? []).filter((row) => Number(row.id) > Number(params[1])).slice(0, Number(params[2]))
      : text.includes("WHERE x.id = ANY")
        ? (state.byId[kind] ?? [])
        : [];
  const query = Promise.resolve(rows) as Promise<Row[]> & { cursor: () => ReturnType<typeof cursor> };
  query.cursor = () => cursor(state.sweep[kind] ?? []);
  return query;
};

const client = {
  unsafe,
  listen: async () => ({ unlisten: async () => {} }),
};

mock.module("postgres", () => ({ default: () => client }));
mock.module("../db/client", () => ({ databaseUrl: "postgres://search.test" }));
mock.module("../kv", () => ({
  exclusive: async (_name: string, _ttl: number, job: () => Promise<unknown>) => job(),
  getJson: async (key: string) => state.json.get(key) ?? null,
  setJson: async (key: string, value: unknown) => {
    state.json.set(key, value);
  },
  setAdd: async (_key: string, members: string[], cap: number) => {
    state.sets.push({ members, cap });
    return state.added ?? members.length;
  },
  setTake: async (_key: string, n: number) => state.queue.splice(0, n),
}));
mock.module("./es", () => ({
  esOn: true,
  putTemplate: async () => {},
  es: async (_method: string, path: string, body?: unknown) => {
    if (path.startsWith("/_bulk")) {
      if (state.rejectBulk) throw new Error("bulk failed");
      state.batches.push(body as unknown[]);
    }
    if (path.includes("_delete_by_query")) state.deletes++;
    return { errors: false };
  },
  EsUnavailable: class EsUnavailable extends Error {},
}));
mock.module("@sentry/bun", () => ({ captureException: () => {} }));
mock.module("../../shared/log", () => ({
  logger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }),
}));

const { flushSearchIndex, sweepSearchIndex } = await import("./sync");

beforeEach(() => {
  state.queue = [];
  state.queries = [];
  state.batches = [];
  state.byId = {};
  state.byArtist = {};
  state.sweep = {};
  state.listeners = [];
  state.json.clear();
  state.sets = [];
  state.added = undefined;
  state.rejectBulk = false;
  state.deletes = 0;
});

test("a rename writes the artist and all of its children in one bulk request", async () => {
  state.queue = ["artists:1"];
  state.byId.artists = [{ id: 1, name: "Renamed", artist: null, pop: 4 }];
  state.byArtist.albums = [
    { id: 10, name: "First", artist: "Renamed", pop: 1 },
    { id: 11, name: "Second", artist: "Renamed", pop: 2 },
  ];
  state.byArtist.tracks = [{ id: 20, name: "Song", artist: "Renamed", pop: 3 }];

  await flushSearchIndex();

  expect(state.batches).toHaveLength(1);
  expect(state.batches[0]).toEqual([
    { index: { _index: "ours_artists", _id: "1" } },
    expect.objectContaining({ name: "Renamed" }),
    { index: { _index: "ours_albums", _id: "10" } },
    expect.objectContaining({ name: "First" }),
    { index: { _index: "ours_albums", _id: "11" } },
    expect.objectContaining({ name: "Second" }),
    { index: { _index: "ours_tracks", _id: "20" } },
    expect.objectContaining({ name: "Song" }),
  ]);
});

test("album listener totals come from one grouped query per batch", async () => {
  state.queue = ["albums:10", "albums:11"];
  state.byId.albums = [
    { id: 10, name: "First", artist: "Artist", pop: 5 },
    { id: 11, name: "Second", artist: "Artist", pop: 2 },
  ];
  state.listeners = [{ id: 10, n: 3 }];

  await flushSearchIndex();

  expect(state.batches[0]).toEqual([
    { index: { _index: "ours_albums", _id: "10" } },
    expect.objectContaining({ pop: 8 }),
    { index: { _index: "ours_albums", _id: "11" } },
    expect.objectContaining({ pop: 2 }),
  ]);
  const selects = state.queries.filter((query) => query.text.includes("FROM albums x"));
  expect(selects).toHaveLength(1);
  expect(selects[0]!.text).not.toContain("SELECT count(*)");
  const counts = state.queries.filter((query) => query.text.includes("FROM user_albums"));
  expect(counts).toEqual([expect.objectContaining({ params: [[10, 11]] })]);
});

test("track documents use the trigger-maintained listener total", async () => {
  state.queue = ["tracks:20"];
  state.byId.tracks = [{ id: 20, name: "Song", artist: "Artist", pop: 9 }];

  await flushSearchIndex();

  expect(state.queries.some((query) => query.text.includes("user_tracks"))).toBe(false);
  expect(state.queries.find((query) => query.text.includes("FROM tracks x"))!.text).toContain("x.local_listeners");
  expect(state.batches[0]).toEqual([
    { index: { _index: "ours_tracks", _id: "20" } },
    expect.objectContaining({ pop: 9 }),
  ]);
});

test("a full dirty queue schedules a resweep from the dropped ids", async () => {
  state.queue = ["tracks:20"];
  state.byId.tracks = [{ id: 20, name: "Song", artist: "Artist", pop: 9 }];
  state.rejectBulk = true;
  state.added = 0;

  await expect(flushSearchIndex()).rejects.toThrow("bulk failed");

  expect(state.json.get("search:resweep")).toEqual({ tracks: 20 });
});

test("a scheduled resweep walks only from the recorded id and leaves deletions to the daily sweep", async () => {
  state.json.set("search:resweep", { tracks: 42 });
  state.sweep.tracks = [[{ id: 43, name: "Song", artist: "Artist", pop: 9 }]];

  await sweepSearchIndex();

  const query = state.queries.find((q) => q.text.includes("FROM tracks x"))!;
  expect(query.text).toContain("WHERE x.id > $1");
  expect(query.params).toEqual([42]);
  expect(state.deletes).toBe(0);
  expect(state.json.get("search:resweep")).toEqual({});
});

test("a deleted document is removed in the same batch", async () => {
  state.queue = ["albums:7"];
  state.byId.albums = [];

  await flushSearchIndex();

  expect(state.batches[0]).toEqual([{ delete: { _index: "ours_albums", _id: "7" } }]);
});
