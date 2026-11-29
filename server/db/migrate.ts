import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { getTableName, isTable } from "drizzle-orm";
import { join } from "node:path";
import * as schema from "./schema";

const migrationsFolder = join(import.meta.dir, "migrations");
const ROLLBACK = new Error("rollback");
const TABLES = Object.values(schema).filter(isTable).map(getTableName);

// The journal can claim a migration ran while its objects are absent, so check the schema the release needs.
async function assertSchema(one: postgres.Sql | postgres.TransactionSql) {
  const missing = await one`
    SELECT name FROM unnest(${TABLES}::text[]) AS name
    WHERE to_regclass('public.' || name) IS NULL`;
  if (missing.length)
    throw new Error(
      `Database schema is missing ${missing.length} table(s): ${missing
        .map((r) => r.name)
        .join(", ")}. Apply the migrations from this release before starting it.`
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
