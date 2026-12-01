import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import { users } from "../db/schema";

type Query = { sql: string; params: unknown[] };

const state = {
  queries: [] as Query[],
  rows: [] as unknown[][],
  error: null as Error | null,
  cosmeticRows: [] as unknown[],
  withCosmeticsCalls: [] as unknown[][],
};

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  if (state.error) throw state.error;
  return { rows: state.rows.shift() ?? [] };
});

const db = Object.assign(tx, {
  transaction: async <T>(job: (inner: typeof tx) => Promise<T>): Promise<T> => job(tx),
});

mock.module("../db/client", () => ({
  db,
  transact: (fn: (inner: typeof tx) => Promise<unknown>) => db.transaction(fn),
  retrySql: async (fn: () => Promise<unknown>) => fn(),
}));
mock.module("../kv", () => ({
  getJson: async () => null,
  setJson: async () => {},
}));
mock.module("../users/repo", () => ({
  publicCols: { id: users.id, username: users.username },
  publicUser: <T>(row: T) => row,
}));
mock.module("../users/appearance", () => ({
  withCosmetics: async (rows: unknown[]) => {
    state.withCosmeticsCalls.push(rows);
    return rows.map((row) => ({ ...(row as object), cosmetics: [] }));
  },
}));

const { consumeToken, hasToken, inviteCount, inviteCounts, inviterNames, leaders, saveToken } = await import("./repo");

beforeEach(() => {
  state.queries = [];
  state.rows = [];
  state.error = null;
  state.withCosmeticsCalls = [];
});

test("saving an invite token clears expired tokens first", async () => {
  await saveToken("hash", 7, 2_000);

  expect(state.queries).toHaveLength(2);
  const [cleanup, insert] = state.queries;
  expect(cleanup!.sql).toContain('delete from "invite_tokens"');
  expect(cleanup!.sql).toContain('"expires_at" <');
  expect(cleanup!.params).toHaveLength(1);
  expect(insert!.sql).toContain('insert into "invite_tokens"');
  expect(insert!.params).toEqual(["hash", 7, 2_000]);
});

test("checking for a reusable token is read-only and requires a matching unexpired row", async () => {
  state.rows = [[["hash"]]];

  expect(await hasToken("hash", 5, 1_700_000_000)).toBe(true);
  expect(await hasToken("hash", 5, 1_700_000_000)).toBe(false);
  expect(state.queries).toHaveLength(2);
  const [query] = state.queries;
  expect(query!.sql).toStartWith('select "hash" from "invite_tokens"');
  expect(query!.sql).toContain('"hash" =');
  expect(query!.sql).toContain('"inviter_id" =');
  expect(query!.sql).toContain('"expires_at" >');
  expect(query!.params).toEqual(["hash", 5, 1_700_000_000]);
});

test("consuming a token records the invite once", async () => {
  state.rows = [[[5]], [[false]]];

  await consumeToken("hash", 5, 9, 1_700_000_000);

  expect(state.queries.map(({ sql }) => sql)).toEqual([
    expect.stringContaining('delete from "invite_tokens"'),
    expect.stringContaining('select "banned" from "users"'),
    expect.stringContaining('insert into "invites"'),
  ]);
  expect(state.queries[0]!.params).toEqual(["hash", 5, 1_700_000_000]);
  expect(state.queries[1]!.params).toEqual([5]);
  expect(state.queries[2]!.params).toEqual([9, 5, 1_700_000_000]);
});

test("an unused, expired or missing token credits nobody", async () => {
  await consumeToken("hash", 5, 9, 1_700_000_000);
  expect(state.queries).toHaveLength(1);
});

test("a self-invite is consumed but never recorded", async () => {
  state.rows = [[[5]]];

  await consumeToken("hash", 5, 5, 1_700_000_000);

  expect(state.queries).toHaveLength(1);
});

test("a missing or banned inviter is not recorded", async () => {
  for (const row of [[], [[true]]]) {
    state.queries = [];
    state.rows = [[[5]], row];

    await consumeToken("hash", 5, 9, 1_700_000_000);

    expect(state.queries).toHaveLength(2);
    expect(state.queries[1]!.sql).toContain('select "banned" from "users"');
  }
});

test("invite counts only include real invitees", async () => {
  state.rows = [[[7, "seven", false, false, 4, 100]]];

  expect(await inviteCount(7)).toBe(4);

  const [query] = state.queries;
  expect(query!.sql).toContain('from "invites"');
  expect(query!.sql).toContain("inner join");
  expect(query!.sql).toContain('"email_verified_at" is not null');
  expect(query!.sql).toContain('"user_artists"');
  expect(query!.params).toEqual([false, false]);
});

test("an inviter without counted invitees has zero", async () => {
  expect(await inviteCount(7)).toBe(0);
});

test("the leaderboard keeps only active accounts and attaches cosmetics", async () => {
  state.rows = [
    [
      [5, "one", false, false, 4, 100],
      [6, "two", false, false, 2, 90],
      [7, "gone", true, false, 9, 80],
    ],
  ];

  const result = await leaders(50);

  expect(result as unknown).toEqual([
    { id: 5, username: "one", invited: 4, cosmetics: [] },
    { id: 6, username: "two", invited: 2, cosmetics: [] },
  ]);
  expect(state.withCosmeticsCalls).toHaveLength(1);
  expect(state.withCosmeticsCalls[0]).toEqual([
    { id: 5, username: "one", invited: 4 },
    { id: 6, username: "two", invited: 2 },
  ]);
  const [query] = state.queries;
  expect(query!.sql).toContain('inner join "users"');
  expect(query!.sql).toContain("group by");
  expect(query!.params).toEqual([false, false]);
});

test("counts and names are returned for every inviter", async () => {
  const rows = [
    [5, "one", false, false, 4, 100],
    [6, "two", false, false, 2, 90],
  ];
  state.rows = [rows, rows];

  expect(await inviteCounts()).toEqual(
    new Map([
      [5, 4],
      [6, 2],
    ])
  );
  expect(await inviterNames()).toEqual([
    { name: "one", invited: 4 },
    { name: "two", invited: 2 },
  ]);

  const [counts, names] = state.queries;
  expect(counts!.sql).toContain("group by");
  expect(names!.sql).toContain('inner join "users"');
  expect(names!.params).toEqual([false, false]);
});

test("a database failure reaches the caller", async () => {
  state.error = new Error("database offline");

  await expect(inviteCount(7)).rejects.toThrow("Failed query");
});
