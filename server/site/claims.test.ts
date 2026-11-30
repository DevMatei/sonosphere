import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Tx } from "../db/client";

type Query = { sql: string; params: unknown[] };

const state = {
  meta: null as string | null,
  kept: [] as unknown[][],
  renamed: [] as unknown[][],
  holders: [] as unknown[][],
  queries: [] as Query[],
  writes: [] as string[],
};

const db = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  const q = query.toLowerCase();
  if (q.startsWith('insert into "meta"')) {
    state.writes.push(String(params[1]));
    return { rows: [] };
  }
  if (q.includes('from "meta"')) return { rows: state.meta === null ? [] : [[state.meta]] };
  if (q.includes('from "username_history"')) return { rows: state.renamed };
  if (q.includes('"username_norm" in')) return { rows: state.holders };
  if (q.includes('from "users"')) return { rows: state.kept };
  throw new Error(`Unexpected query: ${query}`);
});

mock.module("../db/client", () => ({
  db,
  transact: async <T>(job: (tx: Tx) => Promise<T>): Promise<T> => job(db as unknown as Tx),
}));

const { claimAdmins, clearAdminClaims } = await import("./repo");

beforeEach(() => {
  state.meta = null;
  state.kept = [];
  state.renamed = [];
  state.holders = [];
  state.queries = [];
  state.writes = [];
  clearAdminClaims();
});

test("resolves every configured name in one pass", async () => {
  state.meta = JSON.stringify({ ada: 1 });
  state.kept = [[1]];
  state.renamed = [["grace", 2]];
  state.holders = [["ada", 1]];

  const claims = await claimAdmins(["ada", "grace"]);

  expect([...claims]).toEqual([
    ["ada", 1],
    ["grace", 2],
  ]);
  expect(state.queries).toHaveLength(5);
  const [meta, kept, renamed, holders] = state.queries;
  expect(meta!.sql).toContain('from "meta"');
  expect(kept!.sql).toContain('from "users"');
  expect(kept!.params).toEqual([1]);
  expect(renamed!.sql).toContain('from "username_history"');
  expect(renamed!.params).toEqual(["ada", "grace", true]);
  expect(holders!.sql).toContain('"username_norm"');
  expect(state.writes).toEqual([JSON.stringify({ ada: 1, grace: 2 })]);
});

test("keeps the claimed account when a configured name was renamed", async () => {
  state.meta = JSON.stringify({ ada: 1 });
  state.kept = [[1]];
  state.holders = [["ada", 9]];

  const claims = await claimAdmins(["ada"]);

  expect([...claims]).toEqual([["ada", 1]]);
  expect(state.writes).toEqual([]);
});

test("reuses the claim map briefly and clears it on demand", async () => {
  state.holders = [["ada", 3]];

  expect([...(await claimAdmins(["ada"]))]).toEqual([["ada", 3]]);
  const reads = state.queries.length;
  expect([...(await claimAdmins(["ada"]))]).toEqual([["ada", 3]]);
  expect(state.queries).toHaveLength(reads);

  clearAdminClaims();
  await claimAdmins(["ada"]);
  expect(state.queries.length).toBe(reads * 2);
});

test("skips every lookup when no admins are configured", async () => {
  expect(await claimAdmins([])).toEqual(new Map());
  expect(state.queries).toHaveLength(0);
});
