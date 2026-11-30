import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";

type Query = { sql: string; params: unknown[] };

const state = {
  rows: [] as unknown[][],
  queries: [] as Query[],
  error: null as Error | null,
  forgotten: [] as number[],
};

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  if (state.error) throw state.error;
  return { rows: state.rows.shift() ?? [] };
});

mock.module("../db/client", () => ({
  db: tx,
  retrySql: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
}));
mock.module("../music/repo", () => ({
  forgetActiveLink: (userId: number) => {
    state.forgotten.push(userId);
  },
}));

const { removeLink, saveLink, setTokenAuth } = await import("./repo");

const fields = {
  url: "https://music.test",
  username: "edi",
  password: "sealed-password",
  name: "Navidrome",
  version: "0.54.2",
  openSubsonic: true,
  tokenAuth: true,
  createdAt: 1_700_000_000,
};

const link = {
  userId: 7,
  ...fields,
};

beforeEach(() => {
  state.rows = [];
  state.queries = [];
  state.error = null;
  state.forgotten = [];
});

test("saving a link upserts it for the user and forgets the active link", async () => {
  await saveLink(7, fields);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('insert into "subsonic_links"');
  expect(query!.sql).toContain('on conflict ("user_id") do update set');
  expect(query!.params).toEqual([
    7,
    fields.url,
    fields.username,
    fields.password,
    fields.name,
    fields.version,
    fields.openSubsonic,
    fields.tokenAuth,
    fields.createdAt,
    fields.url,
    fields.username,
    fields.password,
    fields.name,
    fields.version,
    fields.openSubsonic,
    fields.tokenAuth,
    fields.createdAt,
  ]);
  expect(state.forgotten).toEqual([7]);
});

test("a failed upsert leaves the active link alone", async () => {
  state.error = new Error("unique violation");

  await expect(saveLink(7, fields)).rejects.toThrow("Failed query");
  expect(state.forgotten).toEqual([]);
});

test("changing the auth mode targets the same stored password", async () => {
  await setTokenAuth(link as never, false);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('update "subsonic_links"');
  expect(query!.sql).toContain('"subsonic_links"."user_id" =');
  expect(query!.sql).toContain('"subsonic_links"."password" =');
  expect(query!.params).toEqual([false, 7, fields.password]);
  expect(state.forgotten).toEqual([7]);
});

test("a token-mode update that misses the row still forgets the active link", async () => {
  await setTokenAuth(link as never, true);

  expect(state.queries).toHaveLength(1);
  expect(state.forgotten).toEqual([7]);
});

test("a failed token-mode update leaves the active link alone", async () => {
  state.error = new Error("connection lost");

  await expect(setTokenAuth(link as never, true)).rejects.toThrow("Failed query");
  expect(state.forgotten).toEqual([]);
});

test("removing a link deletes the user's row and forgets the active link", async () => {
  await removeLink(9);

  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.sql).toContain('delete from "subsonic_links"');
  expect(state.queries[0]!.params).toEqual([9]);
  expect(state.forgotten).toEqual([9]);
});

test("a failed delete leaves the active link alone", async () => {
  state.error = new Error("delete failed");

  await expect(removeLink(9)).rejects.toThrow("Failed query");
  expect(state.forgotten).toEqual([]);
});
