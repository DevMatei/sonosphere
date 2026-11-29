import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { getTableColumns, getTableName, isTable } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { join } from "node:path";
import * as schema from "./schema";

const migrationsFolder = join(import.meta.dir, "migrations");
const ROLLBACK = new Error("rollback");

const TABLES = Object.values(schema).filter(isTable);
const COLUMNS = new Map<string, Set<string>>();
const CONSTRAINTS = new Set<string>();
const INDEXES = new Set<string>();
for (const table of TABLES) {
  const name = getTableName(table);
  COLUMNS.set(name, new Set(Object.values(getTableColumns(table)).map((c) => c.name)));
  const config = getTableConfig(table as PgTable);
  for (const i of config.indexes) if (i.config.name) INDEXES.add(i.config.name);
  for (const c of config.uniqueConstraints) if (c.getName()) CONSTRAINTS.add(c.getName()!);
  for (const f of config.foreignKeys) if (f.getName()) CONSTRAINTS.add(f.getName()!);
  for (const p of config.primaryKeys) if (p.getName()) CONSTRAINTS.add(p.getName()!);
}
const MIGRATION_SQL = readMigrationFiles({ migrationsFolder })
  .flatMap((m) => m.sql)
  .join("\n");
const named = (pattern: RegExp) => [...MIGRATION_SQL.matchAll(pattern)].map((m) => m[1]!.replaceAll('"', ""));
const TRIGGERS = named(/CREATE\s+(?:OR\s+REPLACE\s+)?TRIGGER\s+"?([\w]+)"?/gi);
const FUNCTIONS = named(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+"?([\w]+)"?\s*\(/gi);

// The journal can claim a migration ran while its objects are absent, so check the schema the release needs.
async function assertSchema(one: postgres.Sql | postgres.TransactionSql) {
  const [tables, columns, constraints, indexes, triggers, functions] = await Promise.all([
    one<{ name: string }[]>`SELECT name FROM unnest(${[...COLUMNS.keys()]}::text[]) AS name
      WHERE to_regclass('public.' || name) IS NULL`,
    one<{ table_name: string; column_name: string }[]>`SELECT table_name, column_name
      FROM information_schema.columns WHERE table_schema = 'public'`,
    one<{ name: string }[]>`SELECT conname AS name FROM pg_constraint
      WHERE connamespace = 'public'::regnamespace`,
    one<{ name: string }[]>`SELECT indexname AS name FROM pg_indexes WHERE schemaname = 'public'`,
    one<{ name: string }[]>`SELECT tgname AS name FROM pg_trigger WHERE NOT tgisinternal`,
    one<{ name: string }[]>`SELECT proname AS name FROM pg_proc WHERE pronamespace = 'public'::regnamespace`,
  ]);
  const missing = tables.map((t) => `table ${t.name}`);
  const live = new Map<string, Set<string>>();
  for (const c of columns) {
    const set = live.get(c.table_name) ?? new Set<string>();
    set.add(c.column_name);
    live.set(c.table_name, set);
  }
  for (const [table, want] of COLUMNS)
    for (const column of want) if (!live.get(table)?.has(column)) missing.push(`column ${table}.${column}`);
  const have = (rows: { name: string }[]) => new Set([...rows].map((r) => r.name));
  const liveConstraints = have(constraints);
  const liveIndexes = have(indexes);
  const liveTriggers = have(triggers);
  const liveFunctions = have(functions);
  for (const name of CONSTRAINTS) if (!liveConstraints.has(name)) missing.push(`constraint ${name}`);
  for (const name of INDEXES) if (!liveIndexes.has(name)) missing.push(`index ${name}`);
  for (const name of TRIGGERS) if (!liveTriggers.has(name)) missing.push(`trigger ${name}`);
  for (const name of FUNCTIONS) if (!liveFunctions.has(name)) missing.push(`function ${name}`);
  if (missing.length)
    throw new Error(
      `Database schema is missing ${missing.length} object(s): ${missing.join(", ")}. ` +
        "Apply the migrations from this release before starting it."
    );
}

export async function applyMigrations(url: string) {
  const one = postgres(url, { max: 1, onnotice: () => {} });
  try {
    // two processes starting together must not both migrate
    await one`SELECT pg_advisory_lock(727001)`;
    await migrate(drizzle(one), { migrationsFolder });
    await assertSchema(one);
  } finally {
    await one.end();
  }
}

// Deploy preflight: prove pending migrations apply, then roll back so the live release keeps its schema.
export async function checkMigrations(url: string) {
  const one = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await one.begin(async (tx) => {
      const [table] = await tx`SELECT to_regclass('drizzle.__drizzle_migrations') AS t`;
      const [last] = table?.t ? await tx`SELECT max(created_at) AS at FROM drizzle.__drizzle_migrations` : [];
      for (const m of readMigrationFiles({ migrationsFolder })) {
        if (Number(last?.at ?? 0) >= m.folderMillis) continue;
        for (const statement of m.sql) await tx.unsafe(statement);
      }
      await assertSchema(tx);
      throw ROLLBACK;
    });
  } catch (e) {
    if (e !== ROLLBACK) throw e;
  } finally {
    await one.end();
  }
}
