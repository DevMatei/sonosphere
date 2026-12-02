import { beforeEach, expect, mock, test } from "bun:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Viewer } from "../http";

type Query = { sql: string; params: unknown[] };

const state = {
  queries: [] as Query[],
  catalogRows: [] as unknown[][],
  lockRows: [] as unknown[][],
  nameRows: [] as unknown[][],
  counts: [] as number[],
  existing: null as number | null,
  listRows: [] as unknown[][],
  candidateRows: [] as unknown[][],
  insertRows: [] as unknown[][],
  updates: [] as Query[],
  deletes: [] as Query[],
  audits: [] as unknown[][],
  moveRefs: [] as unknown[][],
  moves: [] as unknown[],
};

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  if (query.startsWith('update "artists"') || query.startsWith('update "albums"')) {
    state.updates.push({ sql: query, params });
    return { rows: [] };
  }
  if (query.startsWith('delete from "catalogue_images"')) {
    state.deletes.push({ sql: query, params });
    return { rows: [] };
  }
  if (query.startsWith('insert into "catalogue_images"')) return { rows: state.insertRows.shift() ?? [] };
  if (query.startsWith('insert into "catalogue_image_votes"')) return { rows: [] };
  if (query.startsWith('delete from "catalogue_image_votes"')) return { rows: [] };
  if (query.includes("for no key update") && (query.includes('from "artists"') || query.includes('from "albums"')))
    return { rows: state.lockRows.shift() ?? [] };
  if (query.startsWith('select "name" from "artists"') || query.startsWith('select "title" from "albums"'))
    return { rows: state.nameRows.shift() ?? [] };
  if (/count\(\*\)/i.test(query)) {
    const n = state.counts.shift() ?? 0;
    return { rows: [[state.existing, n]] };
  }
  if (query.includes('inner join "images"')) return { rows: state.listRows };
  if (query.includes('"score"')) return { rows: state.candidateRows.shift() ?? [] };
  if (query.includes('from "catalogue_images"')) return { rows: state.catalogRows.shift() ?? [] };
  throw new Error(`Unexpected query: ${query}`);
});

const db = Object.assign(tx, {
  transaction: async <T>(job: (inner: typeof tx) => Promise<T>): Promise<T> => job(tx),
});

mock.module("../db/client", () => ({
  db,
  transact: (fn: (inner: typeof tx) => Promise<unknown>) => db.transaction(fn),
  retrySql: async (fn: () => Promise<unknown>) => fn(),
}));
mock.module("../catalog/moves", () => ({
  movePairs: (rows: unknown[]) => {
    state.moves.push(rows);
    return sql`entries`;
  },
  moveRefsTx: async (...args: unknown[]) => {
    state.moveRefs.push(args);
  },
}));
mock.module("../site/audit", () => ({
  audit: async () => {},
  auditTx: async (...args: unknown[]) => {
    state.audits.push(args);
  },
}));
mock.module("../site/roles", () => ({
  isStaff: (u: Viewer | null) => !!u && !u.banned && (u.isAdmin || u.role === "moderator"),
  isAdmin: (u: Viewer | null) => !!u && !u.banned && u.isAdmin,
  configAdminClaims: async () => new Map(),
  configAdminIds: async () => [],
  configAdmins: async () => [],
  syncAdmins: async () => {},
}));

const gallery = await import("./gallery");

const viewer = (id: number, role = "user") =>
  ({ id, username: `user${id}`, role, isAdmin: false, banned: false }) as Viewer;

const reset = () => {
  state.queries = [];
  state.catalogRows = [];
  state.lockRows = [];
  state.nameRows = [];
  state.counts = [];
  state.existing = null;
  state.listRows = [];
  state.candidateRows = [];
  state.insertRows = [];
  state.updates = [];
  state.deletes = [];
  state.audits = [];
  state.moveRefs = [];
  state.moves = [];
};

beforeEach(reset);

test("lists an item's pictures with the viewer's vote and the current main", async () => {
  state.listRows = [
    [1, "image-a", 300, 300, true, -1, true, 7, "edi", 100, 5, 6, 1],
    [2, "image-b", 640, 480, false, 0, false, null, null, 90, 4, 0, 4],
    [3, "image-c", null, null, false, 1, false, 8, "other", 80, 0, 0, 0],
  ];

  const result = await gallery.list("artist", 3, "image-a", 7);

  expect(result).toEqual({
    main: "image-a",
    items: [
      {
        id: 1,
        image: "image-a",
        width: 300,
        height: 300,
        resized: true,
        mine: -1,
        main: true,
        uploaderId: 7,
        uploader: "edi",
        createdAt: 100,
        score: 5,
        up: 6,
        down: 1,
      },
      {
        id: 2,
        image: "image-b",
        width: 640,
        height: 480,
        resized: false,
        mine: 0,
        main: false,
        uploaderId: null,
        uploader: null,
        createdAt: 90,
        score: 4,
        up: 0,
        down: 4,
      },
      {
        id: 3,
        image: "image-c",
        width: null,
        height: null,
        resized: false,
        mine: 1,
        main: false,
        uploaderId: 8,
        uploader: "other",
        createdAt: 80,
        score: 0,
        up: 0,
        down: 0,
      },
    ],
  });
  const [query] = state.queries;
  expect(query!.sql).toContain('from "catalogue_images"');
  expect(query!.sql).toContain('left join "catalogue_image_votes"');
  expect(query!.params).toEqual(["image-a", 7, "artist", 3, "image-a"]);
});

test("anonymous lists are cached per item, main picture and kind", async () => {
  state.listRows = [[1, "image-a", 300, 300, true, 0, true, 7, "edi", 100, 5, 6, 1]];

  await gallery.list("album", 101, "image-a", null);
  await gallery.list("album", 101, "image-a", null);
  expect(state.queries).toHaveLength(1);

  await gallery.list("album", 101, "image-b", null);
  await gallery.list("artist", 101, "image-a", null);
  await gallery.list("album", 101, "image-a", 7);
  expect(state.queries).toHaveLength(4);
});

test("an upload starts with its uploader's like and becomes main when the item has none", async () => {
  state.lockRows = [[[null]]];
  state.counts = [0];
  state.insertRows = [[[42]]];
  state.candidateRows = [[[42, "image-a", 100, 1]]];

  expect(await gallery.add("artist", 3, "image-a", 7, 100)).toBe(42);

  const aggregate = state.queries.filter(({ sql }) => /count\(\*\)/i.test(sql));
  expect(aggregate).toHaveLength(1);
  expect(aggregate[0]!.sql).toContain("FILTER");
  expect(state.insertRows).toEqual([]);
  const insert = state.queries.find(({ sql }) => sql.startsWith('insert into "catalogue_images"'))!;
  expect(insert.params).toEqual(["artist", 3, "image-a", 7, 100]);
  const like = state.queries.find(({ sql }) => sql.startsWith('insert into "catalogue_image_votes"'))!;
  expect(like.params).toEqual([42, 7, 1, 100]);
  expect(state.updates).toHaveLength(1);
  expect(state.updates[0]!.sql).toContain('update "artists"');
  expect(state.updates[0]!.params).toEqual(["image-a", 3]);
});

test("a fetched picture joins without a like and leaves a held main picture alone", async () => {
  state.lockRows = [[["image-a"]]];
  state.counts = [1];
  state.insertRows = [[[43]]];
  state.candidateRows = [
    [
      [1, "image-a", 50, 0],
      [43, "image-b", 100, 0],
    ],
  ];

  expect(await gallery.add("album", 5, "image-b", null, 100)).toBe(43);

  expect(state.queries.some(({ sql }) => sql.startsWith('insert into "catalogue_image_votes"'))).toBe(false);
  expect(state.updates).toEqual([]);
});

test("adding an existing picture returns its entry without touching the main picture", async () => {
  state.lockRows = [[["image-a"]]];
  state.existing = 9;

  expect(await gallery.add("album", 5, "image-a", null, 100)).toBe(9);

  expect(state.queries.some(({ sql }) => sql.startsWith('insert into "catalogue_images"'))).toBe(false);
  expect(state.updates).toEqual([]);
});

test("a full gallery refuses another picture", async () => {
  state.lockRows = [[["image-a"]]];
  state.counts = [12];

  await expect(gallery.add("album", 5, "image-b", 7, 100)).rejects.toMatchObject({
    status: 400,
    key: "galleryFull",
  });
  expect(state.insertRows).toEqual([]);
});

test("adding to an item that no longer exists fails without inserting", async () => {
  state.lockRows = [[]];

  await expect(gallery.add("artist", 3, "image-a", 7, 100)).rejects.toMatchObject({
    status: 404,
    key: "itemNotFound",
  });
  expect(state.catalogRows).toEqual([]);
});

test("offering a picture reports a full gallery instead of throwing", async () => {
  state.lockRows = [[["image-a"]]];
  state.counts = [12];
  expect(await gallery.offer("artist", 3, "image-b")).toBe(false);

  reset();
  state.lockRows = [[[null]]];
  state.counts = [0];
  state.insertRows = [[[1]]];
  expect(await gallery.offer("artist", 3, "image-b")).toBe(true);
});

test("a vote is upserted and can change the main picture", async () => {
  state.catalogRows = [[["artist", 3]]];
  state.lockRows = [[["old-main"]], [["old-main"]]];
  state.candidateRows = [
    [
      [1, "new-main", 100, 10],
      [2, "old-main", 200, 5],
    ],
  ];

  const result = await gallery.vote(7, 9, 1);

  expect(result).toEqual({ kind: "artist", itemId: 3, main: "new-main" });
  const vote = state.queries.find(({ sql }) => sql.startsWith('insert into "catalogue_image_votes"'))!;
  expect(vote.sql).toContain("on conflict");
  expect(vote.params.slice(0, 3)).toEqual([9, 7, 1]);
  expect(state.updates[0]!.params).toEqual(["new-main", 3]);
});

test("a zero vote removes the vote and keeps a current top picture", async () => {
  state.catalogRows = [[["album", 4]]];
  state.lockRows = [[["image-a"]], [["image-a"]]];
  state.candidateRows = [[[1, "image-a", 100, 10]]];

  const result = await gallery.vote(7, 9, 0);

  expect(result).toEqual({ kind: "album", itemId: 4, main: "image-a" });
  const deletion = state.queries.find(({ sql }) => sql.startsWith('delete from "catalogue_image_votes"'))!;
  expect(deletion.params).toEqual([9, 7]);
  expect(state.updates).toEqual([]);
});

test("a vote for a missing entry or item fails", async () => {
  state.catalogRows = [[]];
  await expect(gallery.vote(7, 9, 1)).rejects.toMatchObject({ status: 404, key: "imageNotFound" });

  reset();
  state.catalogRows = [[["other", 3]]];
  await expect(gallery.vote(7, 9, 1)).rejects.toMatchObject({ status: 404, key: "imageNotFound" });

  reset();
  state.catalogRows = [[["artist", 3]]];
  state.lockRows = [[]];
  await expect(gallery.vote(7, 9, 1)).rejects.toMatchObject({ status: 404, key: "itemNotFound" });
});

test("an owner removes their picture and the next best becomes main", async () => {
  state.catalogRows = [[["artist", 3, "image-a", 7]]];
  state.lockRows = [[["image-a"]], [["image-a"]]];
  state.nameRows = [[["Artist"]]];

  const result = await gallery.remove(viewer(7), viewer(7), 9);

  expect(result).toEqual({ kind: "artist", itemId: 3, main: null });
  expect(state.deletes[0]!.params).toEqual([9]);
  expect(state.updates[0]!.params).toEqual([null, 3]);
  expect(state.audits).toEqual([]);
});

test("staff can remove someone else's picture and the removal is audited", async () => {
  const admin = { ...viewer(1, "admin"), isAdmin: true } as Viewer;
  state.catalogRows = [[["album", 4, "image-a", 7]]];
  state.lockRows = [[["image-a", "Album"]]];
  state.candidateRows = [[[2, "image-b", 200, 5]]];

  await gallery.remove(admin, admin, 9);

  expect(state.audits).toHaveLength(1);
  expect(state.audits[0]!.slice(0, 2)).toEqual([tx, admin]);
  expect(state.audits[0]![2]).toMatchObject({
    action: "image.remove",
    targetType: "album",
    targetId: 4,
    label: "Image for Album",
    data: { entryId: 9, imageId: "image-a", uploaderId: 7 },
  });
});

test("a member cannot remove someone else's picture", async () => {
  state.catalogRows = [[["artist", 3, "image-a", 7]]];

  await expect(gallery.remove(viewer(8), viewer(8), 9)).rejects.toMatchObject({
    status: 403,
    key: "notYourImage",
  });
  expect(state.lockRows).toEqual([]);
});

test("removing a missing picture fails", async () => {
  state.catalogRows = [[]];

  await expect(gallery.remove(viewer(7), viewer(7), 9)).rejects.toMatchObject({
    status: 404,
    key: "imageNotFound",
  });
});

test("moves fold duplicate entries into the surviving target", async () => {
  state.queries = [];
  const pairs = sql`pairs`;
  const execute = drizzle(async (query) => {
    state.queries.push({ sql: query, params: [] });
    if (query.includes("s.id AS source")) return { rows: [[1, 2]] };
    return { rows: [] };
  });
  const moveTx = Object.assign(execute, {
    transaction: async <T>(job: (inner: typeof execute) => Promise<T>): Promise<T> => job(execute),
  });

  await gallery.moveEntriesTx(moveTx as never, "artist", pairs);

  expect(state.moves).toEqual([[[1, 2]]]);
  expect(state.moveRefs).toHaveLength(3);
  expect(state.queries.some(({ sql }) => /delete from/i.test(sql))).toBe(true);
});
