import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";

type Query = { sql: string; params: unknown[] };

const state = {
  rows: [] as unknown[][],
  queries: [] as Query[],
};

const db = drizzle(async (sql, params) => {
  state.queries.push({ sql, params });
  return { rows: state.rows };
});

mock.module("../db/client", () => ({ db }));

const { eventLineups } = await import("./lineup");

beforeEach(() => {
  state.rows = [];
  state.queries = [];
});

test("groups the billed artists by event in position order", async () => {
  state.rows = [
    [1, "First", "img-1"],
    [1, "Second", null],
    [2, "Third", "img-3"],
  ];

  const lineups = await eventLineups([1, 2]);

  expect(lineups.get(1)).toEqual([
    { name: "First", image: "img-1" },
    { name: "Second", image: null },
  ]);
  expect(lineups.get(2)).toEqual([{ name: "Third", image: "img-3" }]);
  expect(lineups.has(3)).toBe(false);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('from "event_artists"');
  expect(query!.sql).toContain('inner join "artists"');
  expect(query!.sql).toContain('order by "event_artists"."event_id" asc, "event_artists"."position" asc');
  expect(query!.params).toEqual([1, 2]);
});

test("asks for nothing when there are no events", async () => {
  expect((await eventLineups([])).size).toBe(0);
  expect(state.queries).toEqual([]);
});

test("leaves events without a line-up out of the map", async () => {
  expect((await eventLineups([9])).size).toBe(0);
});
