import { beforeEach, expect, mock, test } from "bun:test";
import * as schema from "./schema";
import { getTableColumns, getTableName, isTable } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { readMigrationFiles } from "drizzle-orm/migrator";

const migrationsFolder = `${import.meta.dir}/migrations`;
const migrations = readMigrationFiles({ migrationsFolder });
const latest = Math.max(0, ...migrations.map((migration) => migration.folderMillis));
const statements = migrations.flatMap((migration) => migration.sql);
const migrationSql = statements.join("\n");
const named = (pattern: RegExp) => [...migrationSql.matchAll(pattern)].map((match) => match[1]!.replaceAll('"', ""));

const tables = Object.values(schema).filter(isTable);
const columns = new Map<string, Set<string>>();
const constraints = new Set<string>();
const indexes = new Set<string>();
for (const table of tables) {
  const name = getTableName(table);
  columns.set(name, new Set(Object.values(getTableColumns(table)).map((column) => column.name)));
  const config = getTableConfig(table as PgTable);
  for (const index of config.indexes) if (index.config.name) indexes.add(index.config.name);
  for (const constraint of config.uniqueConstraints) if (constraint.getName()) constraints.add(constraint.getName()!);
  for (const key of config.foreignKeys) if (key.getName()) constraints.add(key.getName()!);
  for (const key of config.primaryKeys) if (key.getName()) constraints.add(key.getName()!);
}

type Query = { label: string; text: string };
type Live = {
  tables: string[];
  columns: { table_name: string; column_name: string }[];
  constraints: string[];
  indexes: string[];
  triggers: string[];
  functions: string[];
};
type Executor = ((strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown[]>) & {
  unsafe?: (statement: string) => Promise<void>;
  begin?: (fn: (tx: Executor) => Promise<unknown>) => Promise<unknown>;
  end?: () => Promise<void>;
};

const freshLive = (): Live => ({
  tables: [],
  columns: [...columns].flatMap(([table_name, names]) =>
    [...names].map((column_name) => ({ table_name, column_name }))
  ),
  constraints: [...constraints],
  indexes: [...indexes],
  triggers: named(/CREATE\s+(?:OR\s+REPLACE\s+)?TRIGGER\s+"?([\w]+)"?/gi),
  functions: named(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+"?([\w]+)"?\s*\(/gi),
});

const state = {
  lastApplied: 0 as number,
  live: freshLive(),
  queries: [] as Query[],
  unsafe: 0,
  migrated: 0,
  ended: 0,
  beginFailure: null as Error | null,
  migrateFailure: null as Error | null,
};

const respond = async (text: string): Promise<unknown[]> => {
  if (text.includes("pg_advisory_xact_lock_shared")) return [];
  if (text.includes("pg_advisory_xact_lock(")) return [];
  if (text.includes("to_regclass('drizzle.__drizzle_migrations')")) return [{ t: "drizzle.__drizzle_migrations" }];
  if (text.includes("max(created_at)")) return [{ at: state.lastApplied }];
  if (text.includes("pg_advisory_lock(")) return [];
  if (text.includes("SELECT name FROM unnest")) return state.live.tables.map((name) => ({ name }));
  if (text.includes("information_schema.columns")) return state.live.columns;
  if (text.includes("FROM pg_constraint")) return state.live.constraints.map((name) => ({ name }));
  if (text.includes("FROM pg_indexes")) return state.live.indexes.map((name) => ({ name }));
  if (text.includes("FROM pg_trigger")) return state.live.triggers.map((name) => ({ name }));
  if (text.includes("FROM pg_proc")) return state.live.functions.map((name) => ({ name }));
  throw new Error(`Unexpected query: ${text}`);
};

const executor = (label: string): Executor => {
  const run = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = Array.isArray(strings) ? strings.join("?") : String(strings);
    state.queries.push({ label, text });
    void values;
    return respond(text);
  }) as Executor;
  run.unsafe = async (statement: string) => {
    state.unsafe++;
    state.queries.push({ label, text: statement });
  };
  run.begin = async (fn: (tx: Executor) => Promise<unknown>) => {
    if (state.beginFailure) throw state.beginFailure;
    return fn(executor(`${label}:tx`));
  };
  run.end = async () => {
    state.ended++;
  };
  return run;
};

const root = executor("root");

mock.module("postgres", () => ({ default: () => root }));
mock.module("drizzle-orm/postgres-js", () => ({ drizzle: () => ({}) }));
mock.module("drizzle-orm/postgres-js/migrator", () => ({
  migrate: async () => {
    state.migrated++;
    if (state.migrateFailure) throw state.migrateFailure;
  },
}));

const { applyMigrations, checkMigrations } = await import("./migrate");

beforeEach(() => {
  state.lastApplied = latest;
  state.live = freshLive();
  state.queries = [];
  state.unsafe = 0;
  state.migrated = 0;
  state.ended = 0;
  state.beginFailure = null;
  state.migrateFailure = null;
});

test("an up-to-date schema is verified under a shared lock and needs no migration", async () => {
  await applyMigrations("postgres://fixture/db");

  expect(state.queries[0]!.text).toContain("pg_advisory_xact_lock_shared(?");
  expect(state.queries.some((query) => query.text.includes("pg_advisory_lock("))).toBe(false);
  expect(state.migrated).toBe(0);
  expect(state.ended).toBe(1);
  expect(state.queries.filter((query) => query.label === "root:tx").length).toBeGreaterThanOrEqual(8);
});

test("pending migrations are applied under an exclusive lock and then verified", async () => {
  state.lastApplied = 0;

  await applyMigrations("postgres://fixture/db");

  expect(state.migrated).toBe(1);
  expect(state.queries.some((query) => query.text.includes("pg_advisory_lock(?"))).toBe(true);
  expect(
    state.queries.some((query) => query.text.includes("information_schema.columns") && query.label === "root")
  ).toBe(true);
  expect(state.ended).toBe(1);
});

test("checkMigrations runs pending SQL then rolls the whole rehearsal back", async () => {
  state.lastApplied = 0;

  await checkMigrations("postgres://fixture/db");

  expect(state.unsafe).toBe(statements.length);
  expect(state.migrated).toBe(0);
  expect(state.ended).toBe(1);
  expect(state.queries.some((query) => query.text.includes("information_schema.columns"))).toBe(true);
});

test("checkMigrations skips SQL when the database is already current", async () => {
  await checkMigrations("postgres://fixture/db");

  expect(state.unsafe).toBe(0);
  expect(state.migrated).toBe(0);
  expect(state.ended).toBe(1);
});

test("a schema that is missing expected objects fails loudly", async () => {
  state.live.tables = ["users"];

  await expect(applyMigrations("postgres://fixture/db")).rejects.toThrow("Database schema is missing");
  expect(state.migrated).toBe(0);
  expect(state.ended).toBe(1);
});

test("connection failures still release the client", async () => {
  state.beginFailure = new Error("connection refused");

  await expect(applyMigrations("postgres://fixture/db")).rejects.toThrow("connection refused");
  expect(state.ended).toBe(1);
  expect(state.migrated).toBe(0);
});
