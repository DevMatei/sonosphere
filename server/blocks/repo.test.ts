import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Tx } from "../db/client";

type Query = { sql: string; params: unknown[] };

const state = {
  rows: [] as unknown[][],
  queries: [] as Query[],
  events: [] as string[],
};

const db = drizzle(async (sql, params) => {
  state.queries.push({ sql, params });
  return { rows: state.rows.shift() ?? [] };
});

mock.module("../db/client", () => ({
  db,
  transact: async <T>(fn: (connection: Tx) => Promise<T>): Promise<T> => {
    state.events.push("begin");
    try {
      const result = await fn(db as unknown as Tx);
      state.events.push("commit");
      return result;
    } catch (error) {
      state.events.push("rollback");
      throw error;
    }
  },
}));
mock.module("../users/appearance", () => ({
  styleCols: {},
  appearanceCols: {},
  userAppearance: () => ({}),
  withCosmetics: <T>(rows: T[]) => rows.map((row) => ({ ...row, cosmetics: [] })),
}));

const repo = await import("./repo");

beforeEach(() => {
  state.rows = [];
  state.queries = [];
  state.events = [];
});

test("blockedBy lists the people this user blocked, with appearance", async () => {
  state.rows = [[[9, "blocked", "", "", null, 100]]];

  expect(await repo.blockedBy(7)).toEqual([
    { id: 9, username: "blocked", realname: "", country: "", image: null, blockedAt: 100, cosmetics: [] },
  ]);

  const [query] = state.queries;
  expect(query!.sql).toContain('from "blocks"');
  expect(query!.sql).toContain('inner join "users" on "users"."id" = "blocks"."blocked_id"');
  expect(query!.sql).toContain('"blocks"."blocker_id" =');
  expect(query!.sql).toContain('order by "blocks"."created_at" desc');
  expect(query!.params).toEqual([7]);
});

test("block stores the block and removes follows in both directions", async () => {
  await repo.block(7, 9);

  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.queries).toHaveLength(2);
  expect(state.queries[0]!.sql).toContain('insert into "blocks"');
  expect(state.queries[0]!.sql).toContain("on conflict do nothing");
  expect(state.queries[0]!.params.slice(0, 2)).toEqual([7, 9]);
  expect(typeof state.queries[0]!.params[2]).toBe("number");
  expect(state.queries[1]!.sql).toContain('delete from "follows"');
  expect(state.queries[1]!.params).toEqual([7, 9, 9, 7]);
});

test("block rolls back when the follow cleanup fails", async () => {
  const failure = new Error("database went away");
  state.rows = [];
  const original = state.queries.push.bind(state.queries);
  let calls = 0;
  state.queries.push = ((query: Query) => {
    calls++;
    if (calls === 2) throw failure;
    return original(query);
  }) as typeof state.queries.push;

  await expect(repo.block(7, 9)).rejects.toThrow("Failed query");
  expect(state.events).toEqual(["begin", "rollback"]);
});

test("unblock removes only this pair", async () => {
  await repo.unblock(7, 9);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('delete from "blocks"');
  expect(query!.sql).toContain('"blocks"."blocker_id" =');
  expect(query!.sql).toContain('"blocks"."blocked_id" =');
  expect(query!.params).toEqual([7, 9]);
});
