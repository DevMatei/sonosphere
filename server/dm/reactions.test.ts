import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Tx } from "../db/client";

type Query = { sql: string; params: unknown[] };

const state = {
  deleted: [] as unknown[][],
  reactions: [] as unknown[][],
  allowed: true,
  failWrite: false,
  attempts: [] as string[],
  queries: [] as Query[],
  events: [] as string[],
};

const tx = drizzle(async (sql, params) => {
  state.queries.push({ sql, params });
  const query = sql.toLowerCase();
  if (query.startsWith("delete from")) {
    if (state.failWrite) throw new Error("database is down");
    return { rows: state.deleted };
  }
  if (query.startsWith("insert into")) return { rows: [] };
  if (query.startsWith("select")) return { rows: state.reactions };
  throw new Error(`Unexpected query: ${sql}`);
});

mock.module("../db/client", () => ({
  db: tx,
  transact: async <T>(fn: (connection: Tx) => Promise<T>): Promise<T> => {
    state.events.push("begin");
    try {
      const result = await fn(tx as unknown as Tx);
      state.events.push("commit");
      return result;
    } catch (error) {
      state.events.push("rollback");
      throw error;
    }
  },
}));
mock.module("../kv", () => ({
  attempt: async (key: string) => {
    state.attempts.push(key);
    return state.allowed;
  },
}));
mock.module("../http", () => ({
  fail: (status: number, key: string) => {
    throw Object.assign(new Error(`${status}:${key}`), { status, key });
  },
}));

const { checkReaction, reactionsOf, toggle } = await import("./reactions");

beforeEach(() => {
  state.deleted = [];
  state.reactions = [];
  state.allowed = true;
  state.failWrite = false;
  state.attempts = [];
  state.queries = [];
  state.events = [];
});

test("reactionsOf skips the query when there are no messages", async () => {
  expect((await reactionsOf("dm", [])).size).toBe(0);
  expect(state.queries).toEqual([]);
});

test("reactionsOf groups users by emoji in the order they reacted", async () => {
  state.reactions = [
    [11, 7, "❤️"],
    [11, 8, "😂"],
    [11, 9, "❤️"],
    [12, 8, "👍"],
  ];

  const reactions = await reactionsOf("dm", [11, 12]);

  expect(reactions.get(11)).toEqual([
    { emoji: "❤️", users: [7, 9] },
    { emoji: "😂", users: [8] },
  ]);
  expect(reactions.get(12)).toEqual([{ emoji: "👍", users: [8] }]);
  expect(reactions.has(13)).toBe(false);

  const [query] = state.queries;
  expect(query!.sql).toContain('from "dm_reactions"');
  expect(query!.sql).toContain('order by "dm_reactions"."created_at"');
  expect(query!.params).toEqual([11, 12]);
});

test("reactionsOf reads group reactions from the group table", async () => {
  state.reactions = [[3, 7, "🔥"]];

  expect((await reactionsOf("group", [3])).get(3)).toEqual([{ emoji: "🔥", users: [7] }]);
  expect(state.queries[0]!.sql).toContain('from "dm_group_reactions"');
});

test("checkReaction only accepts one of the offered reactions", async () => {
  const rejected = await checkReaction(7, "👎").catch((error: unknown) => error);

  expect(rejected).toMatchObject({ status: 400, key: "pickOneReactions" });
  expect(state.attempts).toEqual([]);

  expect(await checkReaction(7, "❤️")).toBe("❤️");
  expect(state.attempts).toEqual(["dm-react:7"]);
});

test("checkReaction reports a rate limit before returning the emoji", async () => {
  state.allowed = false;

  await expect(checkReaction(7, "🔥")).rejects.toMatchObject({ status: 429, key: "youreReactingTooQuickly" });
  expect(state.attempts).toEqual(["dm-react:7"]);
});

test("toggle removes an existing reaction without inserting another", async () => {
  state.deleted = [["❤️"]];
  state.reactions = [];

  expect(await toggle("dm", 11, 7, "❤️")).toEqual([]);

  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.queries).toHaveLength(2);
  expect(state.queries[0]!.sql).toContain('delete from "dm_reactions"');
  expect(state.queries[0]!.params).toEqual([11, 7, "❤️"]);
  expect(state.queries[1]!.sql).toContain("select");
});

test("toggle adds a missing reaction and returns the refreshed list", async () => {
  state.deleted = [];
  state.reactions = [[11, 7, "🔥"]];

  expect(await toggle("group", 11, 7, "🔥")).toEqual([{ emoji: "🔥", users: [7] }]);

  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.queries).toHaveLength(3);
  expect(state.queries[1]!.sql).toContain('insert into "dm_group_reactions"');
  expect(state.queries[1]!.sql).toContain("on conflict do nothing");
  expect(state.queries[1]!.params.slice(0, 3)).toEqual([11, 7, "🔥"]);
  expect(typeof state.queries[1]!.params[3]).toBe("number");
});

test("toggle rolls back when the write fails", async () => {
  state.failWrite = true;

  await expect(toggle("dm", 11, 7, "❤️")).rejects.toThrow('delete from "dm_reactions"');
  expect(state.events).toEqual(["begin", "rollback"]);
});
