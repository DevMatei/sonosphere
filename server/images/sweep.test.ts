import { beforeEach, expect, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Conn } from "../db/client";
import { sweepUnused } from "./sweep";

type Query = { sql: string; params: unknown[] };
type Candidate = { id: string; key: string | null };
type Removed = { key: string | null; size: number };

const state = {
  candidates: [] as Candidate[],
  deleteResults: [] as Removed[][],
  queries: [] as Query[],
  events: [] as string[],
  deleteError: null as Error | null,
  storageError: null as Error | null,
  storageErrorKey: null as string | null,
};

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  if (query.startsWith('select "id" from "images"')) {
    state.events.push("select");
    return { rows: state.candidates.map((row) => [row.id]) };
  }
  if (query.startsWith('delete from "images"')) {
    state.events.push("delete-row");
    if (state.deleteError) throw state.deleteError;
    return { rows: (state.deleteResults.shift() ?? []).map((row) => [row.key, row.size]) };
  }
  if (query.startsWith('update "site_storage"')) {
    state.events.push("release");
    return { rows: [] };
  }
  throw new Error(`Unexpected query: ${query}`);
});

const deleteObject = async (key: string) => {
  state.events.push(`delete:${key}`);
  if (key === state.storageErrorKey && state.storageError) throw state.storageError;
};

const deleteFiles = async (key: string) => {
  await Promise.all([deleteObject(`${key}.webp`), deleteObject(`${key}-s.webp`)]);
};

// the proxy driver has no transactions, so this one records where it would begin, commit or roll back
const conn = Object.assign(tx, {
  transaction: async <T>(job: (inner: typeof tx) => Promise<T>): Promise<T> => {
    state.events.push("begin");
    try {
      const result = await job(tx);
      state.events.push("commit");
      return result;
    } catch (e) {
      state.events.push("rollback");
      throw e;
    }
  },
});

const run = () => sweepUnused(conn as unknown as Conn, deleteFiles);

beforeEach(() => {
  state.candidates = [];
  state.deleteResults = [];
  state.queries = [];
  state.events = [];
  state.deleteError = null;
  state.storageError = null;
  state.storageErrorKey = null;
});

test("deletes a conditionally unused row before deleting the returned storage key", async () => {
  state.candidates = [{ id: "image-a", key: "img/stale" }];
  state.deleteResults = [[{ key: "img/image-a", size: 120 }]];

  await run();

  expect(state.events).toEqual([
    "select",
    "begin",
    "delete-row",
    "delete:img/image-a.webp",
    "delete:img/image-a-s.webp",
    "release",
    "commit",
  ]);
  expect(state.queries).toHaveLength(3);
  const deletion = state.queries[1]!;
  expect(deletion.sql).toContain('delete from "images"');
  expect(deletion.sql).toContain("returning");
  expect(deletion.params).toEqual(["image-a", "https://i.scdn.co/image/%"]);
  const release = state.queries[2]!;
  expect(release.sql).toContain('update "site_storage"');
  expect(release.params).toEqual([120, 1]);
});

test("the conditional delete rechecks textual references before any storage deletion", async () => {
  state.candidates = [{ id: "image-a", key: "img/image-a" }];
  state.deleteResults = [[]];

  await run();

  expect(state.events).toEqual(["select", "begin", "delete-row", "commit"]);
  const deletion = state.queries[1]!;
  expect(deletion.sql).toContain("not exists");
  expect(deletion.sql).toContain('"users"."about"');
  expect(deletion.sql).toContain("'%/api/image/'");
  expect(deletion.sql).toContain('"changelog_posts"."body"');
  for (const table of ["users", "artists", "albums", "catalogue_images"]) {
    expect(deletion.sql).toContain(`from "${table}"`);
  }
});

test("a failed conditional delete leaves storage untouched", async () => {
  state.candidates = [{ id: "image-a", key: "img/image-a" }];
  state.deleteError = new Error("delete failed");

  await expect(run()).rejects.toThrow('delete from "images"');

  expect(state.events).toEqual(["select", "begin", "delete-row", "rollback"]);
});

test("a removed row without a storage key needs no object deletion", async () => {
  state.candidates = [{ id: "image-a", key: null }];
  state.deleteResults = [[{ key: null, size: 40 }]];

  await run();

  expect(state.events).toEqual(["select", "begin", "delete-row", "release", "commit"]);
});

test("a partial storage failure rolls the row deletion back and stops the sweep", async () => {
  state.candidates = [
    { id: "image-a", key: "img/image-a" },
    { id: "image-b", key: "img/image-b" },
  ];
  state.deleteResults = [[{ key: "img/image-a", size: 120 }], [{ key: "img/image-b", size: 80 }]];
  state.storageError = new Error("storage failed");
  state.storageErrorKey = "img/image-a-s.webp";

  await expect(run()).rejects.toThrow("storage failed");

  expect(state.events).toEqual([
    "select",
    "begin",
    "delete-row",
    "delete:img/image-a.webp",
    "delete:img/image-a-s.webp",
    "rollback",
  ]);
  expect(state.queries).toHaveLength(2);
  expect(state.deleteResults).toEqual([[{ key: "img/image-b", size: 80 }]]);
});
