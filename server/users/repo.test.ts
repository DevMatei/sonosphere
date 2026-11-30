import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";

type Query = { sql: string; params: unknown[] };

const state = {
  rows: [] as unknown[][],
  queries: [] as Query[],
};

const db = drizzle(async (sql, params) => {
  state.queries.push({ sql, params });
  return { rows: state.rows.shift() ?? [] };
});

mock.module("../db/client", () => ({
  db,
  transact: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
  retrySql: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
}));

const repo = await import("./repo");

beforeEach(() => {
  state.rows = [];
  state.queries = [];
});

test("profile counts read follows, shouts, loved tracks and journals in one query", async () => {
  state.rows = [[{ followers: 3, following: 4, shouts: 5, loved: 6, journals: 7 }]];

  expect(await repo.profileCounts(9)).toEqual({
    followers: 3,
    following: 4,
    shouts: 5,
    loved: 6,
    journals: 7,
  });
  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.sql.toLowerCase()).toContain('from "follows"');
  expect(state.queries[0]!.sql.toLowerCase()).toContain('from "shouts"');
  expect(state.queries[0]!.sql).toContain("u.banned = false");
});

test("follow state derives both directions from one follows lookup", async () => {
  state.rows = [
    [
      [9, 2],
      [2, 9],
    ],
  ];

  expect(await repo.followState(9, 2)).toEqual({ following: true, followsYou: true });
  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.sql).toContain('from "follows"');
});

test("follow state is false when neither direction follows", async () => {
  expect(await repo.followState(9, 2)).toEqual({ following: false, followsYou: false });
  expect(state.queries).toHaveLength(1);
});
