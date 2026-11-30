import { beforeEach, expect, mock, test } from "bun:test";

type PostgresOptions = {
  max: number;
  idle_timeout: number;
  query_timeout: number;
  connection: Record<string, unknown>;
  onnotice: () => void;
  types: {
    asNumber: { from: number[]; to: number; parse: (value: string) => number; serialize?: (value: number) => string };
  };
};

const tx = { kind: "tx" };
const state = {
  urls: [] as string[],
  options: [] as PostgresOptions[],
  applied: [] as string[],
  checked: [] as string[],
  drizzleArgs: [] as unknown[][],
  transactions: 0,
};

const fakePg = { end: async () => {} };

mock.module("postgres", () => ({
  default: (url: string, options: PostgresOptions) => {
    state.urls.push(url);
    state.options.push(options);
    return fakePg;
  },
}));

mock.module("drizzle-orm/postgres-js", () => ({
  drizzle: (...args: unknown[]) => {
    state.drizzleArgs.push(args);
    return {
      transaction: async (fn: (connection: unknown) => Promise<unknown>) => {
        state.transactions++;
        return fn(tx);
      },
    };
  },
}));

mock.module("./migrate", () => ({
  applyMigrations: async (url: string) => {
    state.applied.push(url);
  },
  checkMigrations: async (url: string) => {
    state.checked.push(url);
  },
}));

const load = async (tag: string) => (await import(`./client?${tag}`)) as typeof import("./client");

const cleanEnv = () => {
  delete process.env.DATABASE_URL;
  delete process.env.DB_POOL;
  delete process.env.DB_IMPORT_POOL;
  delete process.env.DB_HOUSEKEEPING_POOL;
  delete process.env.DB_STATEMENT_TIMEOUT;
  delete process.env.DB_IMPORT_TIMEOUT;
  delete process.env.DB_HOUSEKEEPING_TIMEOUT;
  delete process.env.DB_PARALLEL_WORKERS;
  delete process.env.MIGRATIONS;
  delete process.env.PREFLIGHT;
  delete (globalThis as { __spinPg?: unknown }).__spinPg;
  delete (globalThis as { __spinImportPg?: unknown }).__spinImportPg;
  delete (globalThis as { __spinHousekeepingPg?: unknown }).__spinHousekeepingPg;
};

beforeEach(() => {
  cleanEnv();
  state.urls = [];
  state.options = [];
  state.applied = [];
  state.checked = [];
  state.drizzleArgs = [];
  state.transactions = 0;
});

test("the pool, numeric parsing and startup migrations follow the environment", async () => {
  process.env.DATABASE_URL = "postgres://db.example/sonosphere";
  process.env.DB_POOL = "3";
  process.env.DB_PARALLEL_WORKERS = "2";

  const client = await load("main");

  expect(client.databaseUrl).toBe("postgres://db.example/sonosphere");
  expect(client.preflight).toBe(false);
  expect(state.urls).toEqual([
    "postgres://db.example/sonosphere",
    "postgres://db.example/sonosphere",
    "postgres://db.example/sonosphere",
  ]);
  expect(state.options[0]).toMatchObject({
    max: 3,
    idle_timeout: 60,
    query_timeout: 20_000,
    connection: { max_parallel_workers_per_gather: "2", statement_timeout: 15_000 },
  });
  expect(state.options[1]).toMatchObject({
    max: 2,
    idle_timeout: 60,
    query_timeout: 125_000,
    connection: { max_parallel_workers_per_gather: "2", statement_timeout: 120_000 },
  });
  expect(state.options[2]).toMatchObject({
    max: 2,
    idle_timeout: 60,
    query_timeout: 605_000,
    connection: { max_parallel_workers_per_gather: "2", statement_timeout: 600_000 },
  });
  const numbers = state.options[0]!.types.asNumber;
  expect(numbers.from).toEqual([20, 1700]);
  expect(numbers.parse("42")).toBe(42);
  expect(numbers.serialize?.(42)).toBe("42");
  expect(state.applied).toEqual(["postgres://db.example/sonosphere"]);
  expect(state.checked).toEqual([]);
  expect(state.drizzleArgs[0]![0]).toBe(fakePg);
  expect(state.drizzleArgs[1]![0]).toBe(fakePg);
  expect(state.drizzleArgs[2]![0]).toBe(fakePg);
});

test("missing tuning variables use the documented defaults", async () => {
  const client = await load("defaults");

  expect(client.databaseUrl).toBe("postgres://localhost/sonosphere");
  expect(state.options[0]!.max).toBe(10);
  expect(state.options[1]!.max).toBe(2);
  expect(state.options[2]!.max).toBe(2);
  expect(state.options[0]!.connection).toEqual({ statement_timeout: 15_000 });
  expect(state.options[1]!.connection).toEqual({ statement_timeout: 120_000 });
  expect(state.options[2]!.connection).toEqual({ statement_timeout: 600_000 });
  expect(state.applied).toEqual(["postgres://localhost/sonosphere"]);
});

test("pool sizes and timeouts can be tuned per workload", async () => {
  process.env.DB_POOL = "6";
  process.env.DB_IMPORT_POOL = "3";
  process.env.DB_HOUSEKEEPING_POOL = "1";
  process.env.DB_STATEMENT_TIMEOUT = "30";
  process.env.DB_IMPORT_TIMEOUT = "300";
  process.env.DB_HOUSEKEEPING_TIMEOUT = "900";

  await load("tuning");

  expect(state.options[0]).toMatchObject({ max: 6, query_timeout: 35_000, connection: { statement_timeout: 30_000 } });
  expect(state.options[1]).toMatchObject({
    max: 3,
    query_timeout: 305_000,
    connection: { statement_timeout: 300_000 },
  });
  expect(state.options[2]).toMatchObject({
    max: 1,
    query_timeout: 905_000,
    connection: { statement_timeout: 900_000 },
  });
});

test("the legacy MIGRATIONS=check mode only preflights the schema", async () => {
  process.env.DATABASE_URL = "postgres://check.example/db";
  process.env.MIGRATIONS = "check";

  const client = await load("legacy-preflight");

  expect(client.preflight).toBe(true);
  expect(state.checked).toEqual(["postgres://check.example/db"]);
  expect(state.applied).toEqual([]);
});

test("PREFLIGHT=1 marks the process as a preflight but still applies migrations", async () => {
  process.env.DATABASE_URL = "postgres://preflight.example/db";
  process.env.PREFLIGHT = "1";

  const client = await load("preflight");

  expect(client.preflight).toBe(true);
  expect(state.checked).toEqual([]);
  expect(state.applied).toEqual(["postgres://preflight.example/db"]);
});

test("transactions run through drizzle and retry serialization failures", async () => {
  const client = await load("retry");
  let attempts = 0;

  const result = await client.transactRetry(async (connection) => {
    attempts++;
    expect(connection as unknown).toBe(tx);
    if (attempts === 1) throw Object.assign(new Error("serialize"), { code: "40001" });
    return "committed";
  });

  expect(result).toBe("committed");
  expect(attempts).toBe(2);
  expect(state.transactions).toBe(2);
});

test("retries follow a wrapped cause and stop after three attempts", async () => {
  const client = await load("retry-cause");
  let attempts = 0;

  const result = await client.transactRetry(async () => {
    attempts++;
    if (attempts < 3) throw new Error("deadlock", { cause: { cause: { code: "40P01" } } });
    return attempts;
  });
  expect(result).toBe(3);

  let exhausted = 0;
  await expect(
    client.transactRetry(async () => {
      exhausted++;
      throw Object.assign(new Error("still deadlocked"), { code: "40P01" });
    })
  ).rejects.toThrow("still deadlocked");
  expect(exhausted).toBe(3);
});

test("non-retryable errors are raised after one attempt", async () => {
  const client = await load("no-retry");
  let attempts = 0;

  await expect(
    client.transactRetry(async () => {
      attempts++;
      throw Object.assign(new Error("unique violation"), { code: "23505" });
    })
  ).rejects.toThrow("unique violation");
  expect(attempts).toBe(1);

  attempts = 0;
  await expect(
    client.transactRetry(async () => {
      attempts++;
      throw new Error("application bug");
    })
  ).rejects.toThrow("application bug");
  expect(attempts).toBe(1);
});

test("retrySql reruns plain statements that lose a serialization race", async () => {
  const client = await load("retry-sql");
  let attempts = 0;

  const value = await client.retrySql(async () => {
    attempts++;
    if (attempts === 1) throw Object.assign(new Error("serialize"), { code: "40001" });
    return "row";
  });

  expect(value).toBe("row");
  expect(attempts).toBe(2);

  await expect(
    client.retrySql(async () => {
      throw Object.assign(new Error("bad query"), { code: "42601" });
    })
  ).rejects.toThrow("bad query");
});
