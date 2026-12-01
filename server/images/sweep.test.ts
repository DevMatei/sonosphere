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
  busy: false,
  queries: [] as Query[],
  events: [] as string[],
  deleteError: null as Error | null,
  storageError: null as Error | null,
  storageErrorKey: null as string | null,
  queued: new Map<string, number>(),
};

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  if (query.startsWith('select "id" from "images"')) {
    const locking = query.endsWith("for update skip locked");
    state.events.push(locking ? "lock" : "select");
    if (locking && state.busy) return { rows: [] };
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
  if (query.startsWith('insert into "image_object_deletes"')) {
    state.events.push("queue");
    for (let i = 0; i < params.length; i += 2) state.queued.set(String(params[i]), Number(params[i + 1]));
    return { rows: [] };
  }
  if (query.startsWith('with "due_image_deletes"')) {
    const [at, limit, until] = params.map(Number);
    const due = [...state.queued].filter(([, nextAt]) => nextAt <= at!).slice(0, limit);
    for (const [key] of due) state.queued.set(key, until!);
    return { rows: due.map(([key]) => [key]) };
  }
  if (query.startsWith('delete from "image_object_deletes"')) {
    for (const key of params.slice(1)) state.queued.delete(String(key));
    return { rows: [] };
  }
  if (query.startsWith('update "image_object_deletes"')) {
    for (const key of params.slice(2)) state.queued.set(String(key), Number(params[0]));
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
  state.busy = false;
  state.queries = [];
  state.events = [];
  state.deleteError = null;
  state.storageError = null;
  state.storageErrorKey = null;
  state.queued.clear();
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
    "release",
    "queue",
    "commit",
    "delete:img/image-a.webp",
    "delete:img/image-a-s.webp",
  ]);
  const candidate = state.queries.find(({ sql }) => sql.startsWith('select "id" from "images"'))!;
  expect(candidate.params.at(-1)).toBe(200);
  const lock = state.queries.find(({ sql }) => sql.includes("for update skip locked"))!;
  expect(lock.sql).toContain('select "id" from "images"');
  const deletion = state.queries.find(({ sql }) => sql.startsWith('delete from "images"'))!;
  expect(deletion.sql).toContain("returning");
  expect(deletion.params).toEqual(["image-a", "https://i.scdn.co/image/%"]);
  const release = state.queries.find(({ sql }) => sql.startsWith('update "site_storage"'))!;
  expect(release.sql).toContain('update "site_storage"');
  expect(release.params).toEqual([120, 1]);
});

test("candidate selection and the post-lock delete both check the indexed text references", async () => {
  state.candidates = [{ id: "image-a", key: "img/image-a" }];

  await run();

  expect(state.events).toEqual(["select", "begin", "lock", "delete-row", "commit"]);
  expect(state.queries.filter(({ sql }) => !sql.includes("image_object_deletes"))).toHaveLength(3);
  for (const { sql } of [state.queries[0]!, state.queries[2]!]) {
    expect(sql).toContain('image_text_refs("users"."about") @> ARRAY["images"."id"]');
    expect(sql).toContain('image_text_refs("changelog_posts"."body") @> ARRAY["images"."id"]');
    for (const table of ["users", "artists", "albums", "catalogue_images"]) {
      expect(sql).toContain(`from "${table}"`);
    }
  }
});

test("does not delete a candidate whose row is locked by an attachment", async () => {
  state.candidates = [{ id: "image-a", key: "img/image-a" }];
  state.busy = true;

  await run();

  expect(state.events).toEqual(["select", "begin", "lock", "commit"]);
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

test("deletes all rows in one transaction and releases their total bytes once", async () => {
  state.candidates = Array.from({ length: 9 }, (_, i) => ({ id: `image-${i}`, key: null }));
  state.deleteResults = [Array.from({ length: 9 }, () => ({ key: null, size: 10 }))];

  await run();

  const deletes = state.queries.filter(({ sql }) => sql.startsWith('delete from "images"'));
  expect(deletes).toHaveLength(1);
  expect(deletes[0]!.params.slice(0, 9)).toEqual(state.candidates.map(({ id }) => id));
  const releases = state.queries.filter(({ sql }) => sql.startsWith('update "site_storage"'));
  expect(releases.map(({ params }) => params)).toEqual([[90, 1]]);
  expect(state.events.filter((event) => event === "commit")).toHaveLength(1);
});

test("a storage failure after commit still leaves the rows deleted", async () => {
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
    "release",
    "queue",
    "commit",
    "delete:img/image-a.webp",
    "delete:img/image-a-s.webp",
    "delete:img/image-b.webp",
    "delete:img/image-b-s.webp",
  ]);
  expect(state.queries.filter(({ sql }) => sql.startsWith('delete from "images"'))).toHaveLength(1);
  expect([...state.queued.keys()]).toEqual(["img/image-a"]);

  state.candidates = [];
  state.storageError = null;
  state.events = [];
  state.queued.set("img/image-a", 0);
  await run();
  expect(state.events).toEqual(["select", "delete:img/image-a.webp", "delete:img/image-a-s.webp"]);
  expect(state.queued.size).toBe(0);
});

test("commits before storage deletes and waits for pending deletes", async () => {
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
  expect(state.events).toContain("commit");
  expect(state.events).not.toContain("rollback");
  pending.resolve();
  await expect(sweep).rejects.toThrow("delete failed");
  expect(state.events).not.toContain("rollback");
});

test("deletes object files with bounded concurrency", async () => {
  state.candidates = [{ id: "image-a", key: null }];
  state.deleteResults = [Array.from({ length: 6 }, (_, i) => ({ key: `k${i}`, size: 1 }))];
  const gate = Promise.withResolvers<void>();
  let active = 0;
  let started = 0;
  let most = 0;
  const sweep = sweepUnused(conn as unknown as Conn, async () => {
    active++;
    most = Math.max(most, active);
    started++;
    if (started === 4) gate.resolve();
    await gate.promise;
    active--;
  });
  await gate.promise;
  expect(started).toBe(4);
  gate.resolve();
  await sweep;
  expect(most).toBe(4);
});
