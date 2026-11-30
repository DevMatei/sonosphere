import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Conn } from "../db/client";

type Query = { sql: string; params: unknown[] };

const state = {
  max: null as number | null,
  rows: [] as unknown[][],
  queries: [] as Query[],
};

mock.module("../db/client", () => ({
  db: {},
  transact: async () => {
    throw new Error("not used");
  },
  retrySql: async (fn: () => Promise<unknown>) => fn(),
}));
mock.module("../storage/budget", () => ({
  caps: {
    get siteBytes() {
      return state.max;
    },
    userBytes: 25_000_000,
    dailyWrites: null,
    dailyReads: null,
  },
}));

const { reserveSiteBytes, releaseSiteBytes } = await import("./quota");

const conn = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  return { rows: state.rows.shift() ?? [] };
}) as unknown as Conn;

beforeEach(() => {
  state.max = null;
  state.rows = [];
  state.queries = [];
});

test("reserves bytes against the site counter", async () => {
  state.rows = [[{ id: 1 }]];

  await reserveSiteBytes(conn, 1234);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('update "site_storage"');
  expect(query!.sql).toContain('"used" +');
  expect(query!.sql).toContain("returning");
  expect(query!.sql).not.toContain("<=");
  expect(query!.params).toEqual([1234, 1]);
});

test("refuses a reservation that would exceed the configured site cap", async () => {
  state.max = 1000;
  state.rows = [[{ id: 1 }]];

  await reserveSiteBytes(conn, 1234);

  const [query] = state.queries;
  expect(query!.sql).toContain("<=");
  expect(query!.params).toContain(1000);
  expect(query!.params.slice(0, 2)).toEqual([1234, 1]);
});

test("fails when the counter row is missing or the cap is reached", async () => {
  state.max = 1000;
  state.rows = [[]];

  await expect(reserveSiteBytes(conn, 50)).rejects.toMatchObject({
    status: 503,
    key: "pictureUploadsPausedNow",
  });
});

test("adds the same reservation amount to the counter even when no cap is set", async () => {
  state.rows = [[{ id: 1 }], [{ id: 1 }]];

  await reserveSiteBytes(conn, 7);
  await reserveSiteBytes(conn, 9);

  expect(state.queries.map(({ params }) => params)).toEqual([
    [7, 1],
    [9, 1],
  ]);
});

test("releases bytes from the site counter", async () => {
  await releaseSiteBytes(conn, 4321);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('update "site_storage"');
  expect(query!.sql).toContain('"used" -');
  expect(query!.params).toEqual([4321, 1]);
});

test("a failed release reaches the caller", async () => {
  const failing = drizzle(async () => {
    throw new Error("counter unavailable");
  }) as unknown as Conn;

  await expect(releaseSiteBytes(failing, 1)).rejects.toThrow('update "site_storage"');
});
