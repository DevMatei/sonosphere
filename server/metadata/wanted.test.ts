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

const settle = async () => {
  for (let i = 0; i < 20 && state.adds.length === 0; i++) await Bun.sleep(1);
};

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

test("wantCovers queues the tracks whose album has no cover", async () => {
  const rows = [{ id: 11 }, { id: 12 }, { id: 11 }];
  state.rows = [[[11], [12]]];

  const result = wantCovers(rows, (r) => r.id);
  expect(result).toBe(rows);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('from "tracks"');
  expect(query!.sql).toContain('left join "albums"');
  expect(query!.sql).toContain('"albums"."image_id" is null');
  expect(query!.params).toEqual([11, 12]);

  await settle();
  expect(state.adds).toEqual([{ key: WANTED, members: ["track:11", "track:12"], cap: 20_000 }]);
});

test("wantCovers skips the query when there are no rows", () => {
  expect(wantCovers([], (r: { id: number }) => r.id)).toEqual([]);
  expect(state.queries).toHaveLength(0);
});

test("wantCovers queues nothing when every album already has a cover", async () => {
  state.rows = [[]];

  wantCovers([{ id: 4 }], (r) => r.id);
  await Bun.sleep(5);

  expect(state.queries).toHaveLength(1);
  expect(state.adds).toEqual([{ key: WANTED, members: [], cap: 20_000 }]);
});

test("wantCovers swallows a query failure", async () => {
  state.failure = new Error("database down");

  expect(() => wantCovers([{ id: 4 }], (r) => r.id)).not.toThrow();
  await Bun.sleep(5);

  expect(state.queries).toHaveLength(1);
  expect(state.adds).toHaveLength(0);
});
