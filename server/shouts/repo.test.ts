import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Tx } from "../db/client";

type Query = { sql: string; params: unknown[] };

const state = {
  count: 0,
  empty: false,
  queries: [] as Query[],
  row: [] as unknown[],
};

const db = drizzle(async (sql, params) => {
  state.queries.push({ sql, params });
  if (sql.includes("group by")) return { rows: [] };
  if (sql.includes("count(*)")) return { rows: [[state.count]] };
  return { rows: state.empty ? [] : [state.row] };
});

mock.module("../db/client", () => ({
  db,
  transact: async <T>(fn: (connection: Tx) => Promise<T>): Promise<T> => fn(db as unknown as Tx),
}));

const appearance = await import("../users/appearance");
mock.module("../users/appearance", () => ({ ...appearance, withCosmetics: async (rows: unknown[]) => rows }));

const usersRepo = await import("../users/repo");
const columns = Object.keys(usersRepo.publicCols);
const row = [
  7,
  "hello",
  1,
  null,
  null,
  false,
  ...columns.map((key) => (key === "id" ? 5 : key === "username" ? "ada" : null)),
];

state.row = row;

const repo = await import("./repo");

beforeEach(() => {
  state.count = 0;
  state.empty = false;
  state.queries = [];
});

test("a wall view filters blocked authors inline and loads extras together", async () => {
  state.count = 1;

  const result = await repo.listShouts("artist", 1, 5, 20, 0);

  expect(result.total).toBe(1);
  expect(result.items[0]?.replyCount).toBe(0);
  expect(state.queries).toHaveLength(3);

  const [page, total] = state.queries;
  expect(page!.sql).toContain("not exists");
  expect(page!.sql).toContain('"blocks"."blocker_id"');
  expect(page!.sql).toContain('"blocks"."blocked_id" = "shouts"."author_id"');
  expect(total!.sql).toContain("not exists");
  expect(page!.params).toContain(5);
});

test("catalog shout counts share one in-flight query", async () => {
  state.count = 3;

  const [a, b] = await Promise.all([repo.catalogShoutCount("artist", 41), repo.catalogShoutCount("artist", 41)]);

  expect([a, b]).toEqual([3, 3]);
  expect(state.queries).toHaveLength(1);
  expect(await repo.catalogShoutCount("artist", 41)).toBe(3);
  expect(state.queries).toHaveLength(1);
});

test("a wall view without a viewer has no block filter", async () => {
  state.empty = true;

  const result = await repo.listShouts("artist", 1, 0, 20, 0);

  expect(result).toEqual({ items: [], total: 0 });
  expect(state.queries).toHaveLength(2);
  expect(state.queries[0]!.sql).not.toContain("not exists");
});
