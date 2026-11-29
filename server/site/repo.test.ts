import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Tx } from "../db/client";
import { auditLog } from "../db/schema";

type Query = { sql: string; params: unknown[] };

const state = {
  count: 2,
  queries: [] as Query[],
  events: [] as string[],
  auditError: false,
};

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  if (query.includes("pg_advisory_xact_lock")) {
    state.events.push("lock");
    return { rows: [] };
  }
  if (query.includes('select count(*) from "users"')) {
    state.events.push("count");
    return { rows: [[state.count]] };
  }
  if (query.startsWith('update "users"')) {
    state.events.push("update");
    return { rows: [] };
  }
  if (query.startsWith('insert into "audit_log"')) {
    state.events.push("audit");
    if (state.auditError) throw new Error("audit failed");
    return { rows: [] };
  }
  throw new Error(`Unexpected query: ${query}`);
});

mock.module("../db/client", () => ({
  db: tx,
  retrySql: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
  transact: async <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => {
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

const { changeRole } = await import("./repo");

beforeEach(() => {
  state.count = 2;
  state.queries = [];
  state.events = [];
  state.auditError = false;
});

const writeAudit = async (conn: Tx) => {
  await conn.insert(auditLog).values({ action: "user.role", createdAt: 123 });
};

test("a demotion locks before recounting, then updates and audits in one transaction", async () => {
  expect(await changeRole(7, "admin", "user", writeAudit)).toBe(true);

  expect(state.events).toEqual(["begin", "lock", "count", "update", "audit", "commit"]);
  expect(state.queries).toHaveLength(4);
  expect(state.queries[0]!.sql).toContain("pg_advisory_xact_lock(727004)");
  expect(state.queries[1]!.sql).toContain('select count(*) from "users"');
  expect(state.queries[1]!.params).toEqual([true, "moderator", false]);
  expect(state.queries[2]!.sql).toContain('update "users"');
  expect(state.queries[2]!.params).toEqual([false, "user", 7]);
  expect(state.queries[3]!.sql).toContain('insert into "audit_log"');
});

test("the last admin is rejected after locking without an update or audit", async () => {
  state.count = 1;
  let audited = false;

  expect(
    await changeRole(7, "admin", "moderator", async () => {
      audited = true;
    })
  ).toBe(false);

  expect(audited).toBe(false);
  expect(state.events).toEqual(["begin", "lock", "count", "commit"]);
  expect(state.queries).toHaveLength(2);
});

test("promotions skip the last-admin count but still lock and audit", async () => {
  state.count = 1;

  expect(await changeRole(7, "user", "admin", writeAudit)).toBe(true);

  expect(state.events).toEqual(["begin", "lock", "update", "audit", "commit"]);
  expect(state.queries).toHaveLength(3);
  expect(state.queries[1]!.params).toEqual([true, "admin", 7]);
});

test("an audit failure rolls back the role update", async () => {
  state.auditError = true;

  await expect(changeRole(7, "admin", "user", writeAudit)).rejects.toThrow('insert into "audit_log"');

  expect(state.events).toEqual(["begin", "lock", "count", "update", "audit", "rollback"]);
});
