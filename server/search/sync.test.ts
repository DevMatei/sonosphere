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
  json: new Map<string, unknown>(),
  sets: [] as { members: string[]; cap: number }[],
  added: undefined as number | undefined,
};

const cursor = (pages: Row[][]) => ({
  async *[Symbol.asyncIterator]() {
    for (const page of pages) yield page;
  },
});

const unsafe = (text: string, params: unknown[] = []) => {
  state.queries.push({ text, params });
  const kind = text.includes("FROM artists x") ? "artists" : text.includes("FROM albums x") ? "albums" : "tracks";
  const rows = text.includes("WHERE x.artist_id")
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
    if (path.startsWith("/_bulk")) state.batches.push(body as unknown[]);
    return { errors: false };
  },
  EsUnavailable: class EsUnavailable extends Error {},
}));
mock.module("@sentry/bun", () => ({ captureException: () => {} }));
mock.module("../../shared/log", () => ({
  logger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }),
}));

const { flushSearchIndex } = await import("./sync");

beforeEach(() => {
  state.queue = [];
  state.queries = [];
  state.batches = [];
  state.byId = {};
  state.byArtist = {};
  state.sweep = {};
  state.json.clear();
  state.sets = [];
  state.added = undefined;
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

test("a deleted document is removed in the same batch", async () => {
  state.queue = ["albums:7"];
  state.byId.albums = [];

  await flushSearchIndex();

  expect(state.batches[0]).toEqual([{ delete: { _index: "ours_albums", _id: "7" } }]);
});
