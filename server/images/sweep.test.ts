import { beforeEach, expect, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Conn } from "../db/client";
import { sweepUnused } from "./sweep";

type Query = { sql: string; params: unknown[] };
type Candidate = { id: string; key: string | null };
type Removed = { key: string | null };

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
    return { rows: (state.deleteResults.shift() ?? []).map((row) => [row.key]) };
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

const run = () => sweepUnused(tx as unknown as Conn, deleteFiles);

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
  state.deleteResults = [[{ key: "img/image-a" }]];

  await run();

  expect(state.events).toEqual(["select", "delete-row", "delete:img/image-a.webp", "delete:img/image-a-s.webp"]);
  expect(state.queries).toHaveLength(2);
  const deletion = state.queries[1]!;
  expect(deletion.sql).toContain('delete from "images"');
  expect(deletion.sql).toContain("returning");
  expect(deletion.params).toEqual(["image-a", "https://i.scdn.co/image/%"]);
});

test("the conditional delete rechecks textual references before any storage deletion", async () => {
  state.candidates = [{ id: "image-a", key: "img/image-a" }];
  state.deleteResults = [[]];

  await run();

  expect(state.events).toEqual(["select", "delete-row"]);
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

  expect(state.events).toEqual(["select", "delete-row"]);
});

test("a removed row without a storage key needs no object deletion", async () => {
  state.candidates = [{ id: "image-a", key: null }];
  state.deleteResults = [[{ key: null }]];

  await run();

  expect(state.events).toEqual(["select", "delete-row"]);
});

test("a partial storage failure happens after row deletion and stops the sweep", async () => {
  state.candidates = [
    { id: "image-a", key: "img/image-a" },
    { id: "image-b", key: "img/image-b" },
  ];
  state.deleteResults = [[{ key: "img/image-a" }], [{ key: "img/image-b" }]];
  state.storageError = new Error("storage failed");
  state.storageErrorKey = "img/image-a-s.webp";

  await expect(run()).rejects.toThrow("storage failed");

  expect(state.events).toEqual(["select", "delete-row", "delete:img/image-a.webp", "delete:img/image-a-s.webp"]);
  expect(state.queries).toHaveLength(2);
  expect(state.deleteResults).toEqual([[{ key: "img/image-b" }]]);
});
