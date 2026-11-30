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

const id = (n: number) => n.toString(16).padStart(32, "0");
const shard = (seed: string) => 1 + (Number.parseInt(seed.slice(0, 8), 16) % 16);

beforeEach(() => {
  state.max = null;
  state.rows = [];
  state.queries = [];
});

test("reserves bytes on a shard of the site counter", async () => {
  const image = id(0);

  await reserveSiteBytes(conn, 1234, image);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('insert into "site_storage"');
  expect(query!.sql).toContain("on conflict");
  expect(query!.sql).toContain('"used" +');
  expect(query!.params).toContain(1234);
  expect(query!.params).toContain(shard(image));

  await reserveSiteBytes(conn, 7, id(0xf));
  expect(state.queries[1]!.params).toContain(shard(id(0xf)));
});

test("refuses a reservation that would exceed the configured site cap", async () => {
  state.max = 1000;
  state.rows = [[{ used: 900 }]];

  await expect(reserveSiteBytes(conn, 1234, id(1))).rejects.toMatchObject({
    status: 503,
    key: "pictureUploadsPausedNow",
  });

  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.sql).toContain("SUM");
  expect(state.queries[0]!.sql).toContain("COALESCE");
});

test("allows a reservation within the configured site cap", async () => {
  state.max = 1000;
  state.rows = [[{ used: 900 }]];

  await reserveSiteBytes(conn, 50, id(1));

  expect(state.queries).toHaveLength(2);
  expect(state.queries[1]!.sql).toContain('insert into "site_storage"');
});

test("adds the same reservation amount to the counter even when no cap is set", async () => {
  await reserveSiteBytes(conn, 7, id(2));
  await reserveSiteBytes(conn, 9, id(2));

  expect(state.queries.map(({ params }) => params)).toEqual([
    [1, 7, 7],
    [1, 9, 9],
  ]);
});

test("releases bytes from the same shard", async () => {
  const image = id(3);
  await releaseSiteBytes(conn, 4321, image);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('update "site_storage"');
  expect(query!.sql).toContain('"used" -');
  expect(query!.params).toEqual([4321, shard(image)]);
});

test("a failed release reaches the caller", async () => {
  const failing = drizzle(async () => {
    throw new Error("counter unavailable");
  }) as unknown as Conn;

  await expect(releaseSiteBytes(failing, 1, id(4))).rejects.toThrow('update "site_storage"');
});
