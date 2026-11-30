import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";

type Query = { sql: string; params: unknown[] };

const state = {
  queries: [] as Query[],
  rows: [] as unknown[][],
  error: null as Error | null,
  forgotten: [] as number[],
};

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  if (state.error) throw state.error;
  return { rows: state.rows.shift() ?? [] };
});

const db = Object.assign(tx, {
  transaction: async <T>(job: (inner: typeof tx) => Promise<T>): Promise<T> => job(tx),
});

mock.module("../db/client", () => ({
  db,
  transact: (fn: (inner: typeof tx) => Promise<unknown>) => db.transaction(fn),
  retrySql: async (fn: () => Promise<unknown>) => fn(),
}));
mock.module("../music/repo", () => ({
  forgetActiveLink: (userId: number) => {
    state.forgotten.push(userId);
  },
}));

const { removeLink, saveLink } = await import("./repo");

const fields = {
  url: "https://jellyfin.test",
  username: "edi",
  password: "sealed-password",
  jellyfinUserId: "jellyfin-user",
  deviceId: "device-id",
  name: "Home Jellyfin",
  version: "10.9.0",
  createdAt: 1_700_000_000,
};

beforeEach(() => {
  state.queries = [];
  state.rows = [];
  state.error = null;
  state.forgotten = [];
});

test("saving a link upserts it for the user and forgets cached matches", async () => {
  await saveLink(7, fields);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('insert into "jellyfin_links"');
  expect(query!.sql).toContain('on conflict ("user_id") do update set');
  expect(query!.params).toEqual([
    7,
    fields.url,
    fields.username,
    fields.password,
    fields.jellyfinUserId,
    fields.deviceId,
    fields.name,
    fields.version,
    fields.createdAt,
    fields.url,
    fields.username,
    fields.password,
    fields.jellyfinUserId,
    fields.deviceId,
    fields.name,
    fields.version,
    fields.createdAt,
  ]);
  expect(state.forgotten).toEqual([7]);
});

test("a failed upsert leaves cached matches alone", async () => {
  state.error = new Error("unique violation");

  await expect(saveLink(7, fields)).rejects.toThrow("Failed query");
  expect(state.forgotten).toEqual([]);
});

test("removing a link deletes the user's row and forgets cached matches", async () => {
  await removeLink(7);

  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.sql).toContain('delete from "jellyfin_links"');
  expect(state.queries[0]!.params).toEqual([7]);
  expect(state.forgotten).toEqual([7]);
});

test("a failed delete leaves cached matches alone", async () => {
  state.error = new Error("delete failed");

  await expect(removeLink(7)).rejects.toThrow("Failed query");
  expect(state.forgotten).toEqual([]);
});
