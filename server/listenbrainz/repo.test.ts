import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";

type Query = { sql: string; params: unknown[] };

const state = { rows: [] as unknown[][], queries: [] as Query[] };

const db = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  return { rows: state.rows.shift() ?? [] };
});

mock.module("../db/client", () => ({ db }));

const { listenSpan, listens } = await import("./repo");

beforeEach(() => {
  state.rows = [];
  state.queries = [];
});

test("listenSpan reads only the oldest and latest timestamps", async () => {
  state.rows = [[[100, 900]]];

  expect(await listenSpan(7)).toEqual({ oldest: 100, latest: 900 });

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('min("played_at")');
  expect(query!.sql).toContain('max("played_at")');
  expect(query!.sql).not.toContain("count(");
  expect(query!.params).toEqual([7]);
});

test("listenSpan defaults a listener without plays to zero", async () => {
  expect(await listenSpan(7)).toEqual({ oldest: 0, latest: 0 });
});

test("listens reads each page once and keeps the boundary ties", async () => {
  state.rows = [[]];

  expect(await listens(7, 0, 0, 25)).toEqual([]);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql.toLowerCase()).toContain("fetch first");
  expect(query!.sql.toLowerCase()).toContain("with ties");
  expect(query!.sql.toLowerCase()).not.toContain("offset");
  expect(query!.params).toContain(25);
});

test("listens pages forward and backward from the timestamp bound", async () => {
  state.rows = [[]];
  await listens(7, 100, 0, 5);

  const [forward] = state.queries;
  expect(forward!.sql).toContain('"played_at" > $2');
  expect(forward!.sql).toContain("ASC");

  state.queries = [];
  state.rows = [[]];
  await listens(7, 0, 0, 5);
  expect(state.queries[0]!.sql).toContain("DESC");
});
