import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import { alias } from "drizzle-orm/pg-core";
import { users } from "../db/schema";
import type { Tx } from "../db/client";
import type { AuditRow } from "../../shared/admin";

type Query = { sql: string; params: unknown[] };
const auditSubject = alias(users, "audit_subject");

const state = {
  rows: [] as unknown[][],
  items: [] as AuditRow[],
  queries: [] as Query[],
  calls: [] as unknown[][],
};

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  return { rows: state.rows };
});

mock.module("../db/client", () => ({
  db: tx,
  transact: async <T>(fn: (connection: Tx) => Promise<T>): Promise<T> => fn(tx as unknown as Tx),
}));
mock.module("../site/repo", () => ({
  auditRows: async (...args: unknown[]) => {
    state.calls.push(["auditRows", ...args]);
    return state.items;
  },
  auditSubject,
  insertAudit: async () => {},
  insertAuditTx: async () => {},
}));

const repo = await import("./audit.repo");

const item: AuditRow = {
  id: 1,
  actor: "admin",
  action: "user.ban",
  targetType: "user",
  targetId: 3,
  label: "spammer",
  subject: "spammer",
  note: "spam",
  data: {},
  createdAt: 100,
};

beforeEach(() => {
  state.rows = [];
  state.items = [];
  state.queries = [];
  state.calls = [];
});

test("entries pages raw audit rows and counts the same filter", async () => {
  state.items = [item];
  state.rows = [[1]];

  expect(
    await repo.entries({ actor: "", action: "", subject: "", term: "", automatic: false }, { limit: 10, offset: 20 })
  ).toEqual({ items: [item], total: 1 });

  expect(state.calls[0]![0]).toBe("auditRows");
  expect(state.calls[0]!.slice(2)).toEqual([10, 20]);
  expect(state.queries).toHaveLength(1);
  const query = state.queries[0]!;
  expect(query.sql).toContain('from "audit_log"');
  expect(query.sql).toContain('left join "users" "audit_subject"');
  expect(query.sql).toContain('"audit_log"."actor_name" <>');
  expect(query.params).toEqual(["Automatic"]);
});

test("entries applies actor, action group, subject and text filters", async () => {
  await repo.entries(
    { actor: "Ada", action: "user", subject: "Spammer", term: "spam", automatic: false },
    { limit: 5, offset: 0 }
  );

  const query = state.queries[0]!;
  expect(query.sql).toContain('"audit_log"."action" like');
  expect(query.sql).toContain('"audit_log"."target_label" LIKE');
  expect(query.sql).toContain('"audit_log"."note" LIKE');
  expect(query.sql).toContain("lower(");
  expect(query.params).toContain("ada");
  expect(query.params).toContain("user.%");
  expect(query.params).toContain("spammer");
  expect(query.params).toContain("%spam%");
  expect(query.params).not.toContain("Automatic");
});

test("an exact action keeps its dot and automatic entries can be included", async () => {
  await repo.entries(
    { actor: "", action: "user.ban", subject: "", term: "", automatic: true },
    { limit: 50, offset: 0 }
  );

  const query = state.queries[0]!;
  expect(query.sql).toContain('"audit_log"."action" =');
  expect(query.sql).not.toContain('"audit_log"."action" like');
  expect(query.params).toEqual(["user.ban"]);
});

test("picking an actor includes automatic entries without repeating the actor filter", async () => {
  await repo.entries(
    { actor: "Automatic", action: "", subject: "", term: "", automatic: false },
    { limit: 50, offset: 0 }
  );

  const query = state.queries[0]!;
  expect(query.params).toEqual(["automatic"]);
  expect(query.sql).not.toContain("<>");
});

test("a zero count falls back to zero", async () => {
  state.rows = [];

  expect(
    await repo.entries({ actor: "", action: "", subject: "", term: "", automatic: false }, { limit: 1, offset: 0 })
  ).toEqual({ items: [], total: 0 });
});

test("actors are distinct and ordered case-insensitively", async () => {
  state.rows = [["admin"], ["Automatic"]];

  expect(await repo.actors()).toEqual(["admin", "Automatic"]);

  const query = state.queries[0]!;
  expect(query.sql).toContain("select distinct");
  expect(query.sql).toContain('"actor_name"');
  expect(query.sql).toContain("lower(");
  expect(query.sql).toContain("order by 2");

  state.queries = [];
  expect(await repo.actors()).toEqual(["admin", "Automatic"]);
  expect(state.queries).toHaveLength(0);
});

test("actions are distinct and sorted", async () => {
  state.rows = [["user.ban"], ["settings.update"]];

  expect(await repo.actions()).toEqual(["user.ban", "settings.update"]);

  const query = state.queries[0]!;
  expect(query.sql).toContain("select distinct");
  expect(query.sql).toContain('"action"');
  expect(query.sql).toContain('order by "audit_log"."action" asc');

  state.queries = [];
  expect(await repo.actions()).toEqual(["user.ban", "settings.update"]);
  expect(state.queries).toHaveLength(0);
});
