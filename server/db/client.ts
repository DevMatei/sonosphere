import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "./schema";
import { applyMigrations, checkMigrations } from "./migrate";
import { retrySql } from "./retry";

export const databaseUrl = process.env.DATABASE_URL || "postgres://localhost/sonosphere";

// Postgres sends bigint and numeric (SUM, AVG) as text; nothing the site counts comes near 2^53
const asNumber = { to: 0, from: [20, 1700], serialize: (v: number) => String(v), parse: (v: string) => Number(v) };
const g = globalThis as {
  __spinPg?: ReturnType<typeof postgres<{ asNumber: typeof asNumber }>>;
  __spinImportPg?: ReturnType<typeof postgres<{ asNumber: typeof asNumber }>>;
  __spinHousekeepingPg?: ReturnType<typeof postgres<{ asNumber: typeof asNumber }>>;
};
const seconds = (name: string, fallback: number) => (Number(process.env[name]) || fallback) * 1000;
const WEB_TIMEOUT = seconds("DB_STATEMENT_TIMEOUT", 15);
const IMPORT_TIMEOUT = seconds("DB_IMPORT_TIMEOUT", 120);
const HOUSEKEEPING_TIMEOUT = seconds("DB_HOUSEKEEPING_TIMEOUT", 600);
const options = (max: number, statementTimeout: number) => ({
  max,
  idle_timeout: 60,
  query_timeout: statementTimeout + 5000,
  connection: {
    ...(process.env.DB_PARALLEL_WORKERS ? { max_parallel_workers_per_gather: process.env.DB_PARALLEL_WORKERS } : {}),
    statement_timeout: statementTimeout,
  },
  onnotice: () => {},
  types: { asNumber },
});
export const pg = (g.__spinPg ??= postgres(databaseUrl, options(Number(process.env.DB_POOL) || 10, WEB_TIMEOUT)));
export const importPg = (g.__spinImportPg ??= postgres(
  databaseUrl,
  options(Number(process.env.DB_IMPORT_POOL) || 2, IMPORT_TIMEOUT)
));
export const housekeepingPg = (g.__spinHousekeepingPg ??= postgres(
  databaseUrl,
  options(Number(process.env.DB_HOUSEKEEPING_POOL) || 2, HOUSEKEEPING_TIMEOUT)
));
const legacyPreflight = process.env.MIGRATIONS === "check";
export const preflight = legacyPreflight || process.env.PREFLIGHT === "1";
if (legacyPreflight) await checkMigrations(databaseUrl);
else await applyMigrations(databaseUrl);

export const db = drizzle(pg, { schema });
export const importDb = drizzle(importPg, { schema });
export const housekeepingDb = drizzle(housekeepingPg, { schema });
type Db = typeof db;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type Conn = Db | Tx;

export const transact = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => db.transaction(fn);

export { retrySql } from "./retry";

/** Runs a transaction again when PostgreSQL says the attempt may be retried. */
export function transactRetry<T>(fn: (tx: Tx) => Promise<T>, attempts = 3): Promise<T> {
  return retrySql(() => transact(fn), attempts);
}

/** Import work keeps its own small pool so long batches cannot starve playback requests. */
export const importTransact = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => importDb.transaction(fn);

export function importTransactRetry<T>(fn: (tx: Tx) => Promise<T>, attempts = 3): Promise<T> {
  return retrySql(() => importTransact(fn), attempts);
}

/** Full-table housekeeping gets a small, long-running pool so it cannot occupy web connections. */
export function housekeepingTransactRetry<T>(fn: (tx: Tx) => Promise<T>, attempts = 3): Promise<T> {
  return retrySql(() => housekeepingDb.transaction(fn), attempts);
}
