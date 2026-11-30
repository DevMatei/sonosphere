import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";

type Query = { sql: string; params: unknown[] };
type Add = { key: string; members: string[]; cap: number };

const state = {
  rows: [] as unknown[][],
  queries: [] as Query[],
  adds: [] as Add[],
  failure: null as unknown,
  addFailure: null as unknown,
};

const db = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  if (state.failure) throw state.failure;
  return { rows: state.rows.shift() ?? [] };
});

mock.module("../db/client", () => ({ db }));
mock.module("../kv", () => ({
  setAdd: async (key: string, members: string[], cap: number) => {
    state.adds.push({ key, members, cap });
    if (state.addFailure) throw state.addFailure;
  },
}));

const { want, wantBare, wantCovers, WANTED } = await import("./wanted");

beforeEach(() => {
  state.rows = [];
  state.queries = [];
  state.adds = [];
  state.failure = null;
  state.addFailure = null;
});

test("want queues each non-null id once under its kind", () => {
  want("artist", [3, null, 3, undefined, 0, 8]);

  expect(state.adds).toEqual([{ key: WANTED, members: ["artist:3", "artist:8"], cap: 20_000 }]);
});

test("want passes an empty batch through when there is no id to queue", () => {
  want("track", [null, undefined]);

  expect(state.adds).toEqual([{ key: WANTED, members: [], cap: 20_000 }]);
});

test("want swallows a queue failure", async () => {
  state.addFailure = new Error("kv down");

  want("album", [4]);
  await Bun.sleep(0);

  expect(state.adds).toHaveLength(1);
});

test("wantBare returns the rows and queues only those without a picture", () => {
  const rows = [
    { id: 1, image: null },
    { id: 2, image: "picture" },
    { id: 3, image: null },
  ];

  const result = wantBare("album", rows, (r) => r.id);

  expect(result).toBe(rows);
  expect(state.adds).toEqual([{ key: WANTED, members: ["album:1", "album:3"], cap: 20_000 }]);
});

const flushed = () => Bun.sleep(150);

test("wantCovers queues the tracks whose album has no cover", async () => {
  const rows = [
    { id: 11, image: null },
    { id: 12, image: null },
    { id: 11, image: null },
  ];
  state.rows = [[[11], [12]]];

  const result = wantCovers(rows, (r) => r.id);
  expect(result).toBe(rows);
  expect(state.queries).toHaveLength(0);

  await flushed();
  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('from "tracks"');
  expect(query!.sql).toContain('left join "albums"');
  expect(query!.sql).toContain('"albums"."image_id" is null');
  expect(query!.params).toEqual([11, 12]);

  expect(state.adds).toEqual([{ key: WANTED, members: ["track:11", "track:12"], cap: 20_000 }]);
});

test("wantCovers skips the query when there are no rows", async () => {
  expect(wantCovers([], (r: { id: number }) => r.id)).toEqual([]);
  await flushed();
  expect(state.queries).toHaveLength(0);
});

test("wantCovers skips rows that already have a picture", async () => {
  wantCovers([{ id: 4, image: "cover.jpg" }], (r) => r.id);
  await flushed();

  expect(state.queries).toHaveLength(0);
  expect(state.adds).toHaveLength(0);
});

test("wantCovers batches pages collected in one burst into one query", async () => {
  state.rows = [[[4], [5]]];

  wantCovers([{ id: 4, image: null }], (r) => r.id);
  wantCovers(
    [
      { id: 5, image: null },
      { id: 4, image: null },
    ],
    (r) => r.id
  );
  await flushed();

  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.params).toEqual([4, 5]);
  expect(state.adds).toEqual([{ key: WANTED, members: ["track:4", "track:5"], cap: 20_000 }]);
});

test("wantCovers queues nothing when every album already has a cover", async () => {
  state.rows = [[]];

  wantCovers([{ id: 4, image: null }], (r) => r.id);
  await flushed();

  expect(state.queries).toHaveLength(1);
  expect(state.adds).toEqual([{ key: WANTED, members: [], cap: 20_000 }]);
});

test("wantCovers swallows a query failure", async () => {
  state.failure = new Error("database down");

  expect(() => wantCovers([{ id: 4, image: null }], (r) => r.id)).not.toThrow();
  await flushed();

  expect(state.queries).toHaveLength(1);
  expect(state.adds).toHaveLength(0);
});
