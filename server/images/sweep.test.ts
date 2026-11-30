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
    const locking = query.endsWith("for update skip locked");
    state.events.push(locking ? "lock" : "select");
    const candidates = locking ? state.candidates.filter(({ id }) => params.includes(id)) : state.candidates;
    return { rows: candidates.map(({ id }) => [id]) };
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
    "lock",
    "delete-row",
    "delete:img/image-a.webp",
    "delete:img/image-a-s.webp",
    "release",
    "commit",
  ]);
  expect(state.queries).toHaveLength(4);
  expect(state.queries[0]!.params.at(-1)).toBe(200);
  expect(state.queries[1]!.sql).toContain("for update skip locked");
  const deletion = state.queries[2]!;
  expect(deletion.sql).toContain('delete from "images"');
  expect(deletion.sql).toContain("returning");
  expect(deletion.params).toEqual(["image-a", "https://i.scdn.co/image/%"]);
  const release = state.queries[3]!;
  expect(release.sql).toContain('update "site_storage"');
  expect(release.params).toEqual([120, 1]);
});

test("the conditional delete rechecks textual references before any storage deletion", async () => {
  state.candidates = [{ id: "image-a", key: "img/image-a" }];
  state.deleteResults = [[]];

  await run();

  expect(state.events).toEqual(["select", "begin", "lock", "delete-row", "commit"]);
  const deletion = state.queries[2]!;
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

  expect(state.events).toEqual(["select", "begin", "lock", "delete-row", "rollback"]);
});

test("a removed row without a storage key needs no object deletion", async () => {
  state.candidates = [{ id: "image-a", key: null }];
  state.deleteResults = [[{ key: null, size: 40 }]];

  await run();

  expect(state.events).toEqual(["select", "begin", "lock", "delete-row", "release", "commit"]);
});

test("batches row deletes and releases the total bytes once per batch", async () => {
  state.candidates = Array.from({ length: 9 }, (_, i) => ({ id: `image-${i}`, key: null }));
  state.deleteResults = [Array.from({ length: 8 }, () => ({ key: null, size: 10 })), [{ key: null, size: 20 }]];

  await run();

  const deletes = state.queries.filter(({ sql }) => sql.startsWith('delete from "images"'));
  expect(deletes.map(({ params }) => params.slice(0, -1))).toEqual([
    state.candidates.slice(0, 8).map(({ id }) => id),
    ["image-8"],
  ]);
  const releases = state.queries.filter(({ sql }) => sql.startsWith('update "site_storage"'));
  expect(releases.map(({ params }) => params)).toEqual([
    [80, 1],
    [20, 1],
  ]);
});

test("a partial storage failure rolls back the batch after its storage calls settle", async () => {
  state.candidates = [
    { id: "image-a", key: "img/image-a" },
    { id: "image-b", key: "img/image-b" },
  ];
  state.deleteResults = [
    [
      { key: "img/image-a", size: 120 },
      { key: "img/image-b", size: 80 },
    ],
  ];
  state.storageError = new Error("storage failed");
  state.storageErrorKey = "img/image-a-s.webp";

  await expect(run()).rejects.toThrow("storage failed");

  expect(state.events).toEqual([
    "select",
    "begin",
    "lock",
    "delete-row",
    "delete:img/image-a.webp",
    "delete:img/image-a-s.webp",
    "delete:img/image-b.webp",
    "delete:img/image-b-s.webp",
    "rollback",
  ]);
  expect(state.queries).toHaveLength(3);
});

test("starts storage deletes concurrently and waits for pending deletes before rollback", async () => {
  state.candidates = [
    { id: "image-a", key: null },
    { id: "image-b", key: null },
  ];
  state.deleteResults = [
    [
      { key: "a", size: 10 },
      { key: "b", size: 20 },
    ],
  ];
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<void>();
  const sweep = sweepUnused(conn as unknown as Conn, async (key) => {
    if (key === "a") throw new Error("delete failed");
    started.resolve();
    await pending.promise;
  });
  await started.promise;
  expect(state.events).not.toContain("rollback");
  pending.resolve();
  await expect(sweep).rejects.toThrow("delete failed");
  expect(state.events.at(-1)).toBe("rollback");
});
