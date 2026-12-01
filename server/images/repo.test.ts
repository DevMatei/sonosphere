import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import { contentEtag } from "../etag";

type Query = { sql: string; params: unknown[] };

const state = {
  queries: [] as Query[],
  imageRows: [] as unknown[][],
  deleteImageRows: [] as unknown[][],
  userRows: [] as unknown[][],
  insertError: null as Error | null,
  puts: [] as { key: string; data: Uint8Array; type: string }[],
  deletes: [] as string[],
  deleteError: null as Error | null,
  failPutSuffix: null as string | null,
  writes: [] as number[],
  reserved: [] as { conn: unknown; size: number; seed: string }[],
  released: [] as { conn: unknown; size: number; seed: string }[],
  sweeps: [] as { conn: unknown; remove: (key: string) => Promise<void> }[],
  retries: 0,
};

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  if (query.startsWith('select "key"')) return { rows: state.imageRows };
  if (query.startsWith('delete from "images"')) return { rows: state.deleteImageRows };
  if (query.startsWith('select "used"')) return { rows: state.userRows };
  if (query.startsWith('insert into "images"')) {
    if (state.insertError) throw state.insertError;
    return { rows: [] };
  }
  if (query.startsWith('update "users"')) return { rows: [] };
  throw new Error(`Unexpected query: ${query}`);
});

const db = Object.assign(tx, {
  transaction: async <T>(job: (inner: typeof tx) => Promise<T>): Promise<T> => job(tx),
});

mock.module("../db/client", () => ({
  db,
  transact: (fn: (inner: typeof tx) => Promise<unknown>) => db.transaction(fn),
  retrySql: async (fn: () => Promise<unknown>) => {
    state.retries++;
    return fn();
  },
}));
mock.module("../storage", () => ({
  store: {
    put: async (key: string, data: Uint8Array, type: string) => {
      if (state.failPutSuffix && key.endsWith(state.failPutSuffix)) throw new Error(`put failed: ${key}`);
      state.puts.push({ key, data, type });
    },
    get: async () => null,
    delete: async (key: string) => {
      state.deletes.push(key);
      if (state.deleteError) throw state.deleteError;
    },
  },
}));
mock.module("../storage/budget", () => ({
  spendWrites: async (n: number) => {
    state.writes.push(n);
  },
}));
mock.module("./quota", () => ({
  reserveSiteBytes: async (conn: unknown, size: number, seed: string) => {
    state.reserved.push({ conn, size, seed });
  },
  releaseSiteBytes: async (conn: unknown, size: number, seed: string) => {
    state.released.push({ conn, size, seed });
  },
}));
mock.module("./sweep", () => ({
  drainImageDeletes: async () => {},
  sweepUnused: async (conn: unknown, remove: (key: string) => Promise<void>) => {
    state.sweeps.push({ conn, remove });
  },
}));

const {
  bytesBy,
  deleteImage,
  fileOf,
  findImage,
  saveGif,
  saveImage,
  saveRemoteArt,
  saveRemoteImage,
  setUserBanner,
  setUserImage,
  sweepUnused,
} = await import("./repo");

const IMAGE = { width: 10, height: 20, large: new Uint8Array([1, 2]), small: new Uint8Array([3]) };

const gif = (width: number, height: number, length = 20) => {
  const bytes = Buffer.alloc(length);
  bytes.write("GIF89a", 0, "ascii");
  bytes.writeUInt16LE(width, 6);
  bytes.writeUInt16LE(height, 8);
  return new Uint8Array(bytes);
};

beforeEach(() => {
  state.queries = [];
  state.imageRows = [];
  state.deleteImageRows = [];
  state.userRows = [];
  state.insertError = null;
  state.puts = [];
  state.deletes = [];
  state.deleteError = null;
  state.failPutSuffix = null;
  state.writes = [];
  state.reserved = [];
  state.released = [];
  state.sweeps = [];
  state.retries = 0;
});

test("builds the large and small storage names for a key", () => {
  expect(fileOf("img/abc", "large")).toBe("img/abc.webp");
  expect(fileOf("img/abc", "small")).toBe("img/abc-s.webp");
});

test("saving a converted picture reserves bytes, uploads both files, then inserts the row", async () => {
  const id = await saveImage(IMAGE, 7, 1_700_000_000);

  expect(id).toMatch(/^[0-9a-f]{32}$/);
  expect(state.writes).toEqual([2]);
  expect(state.puts.map(({ key, type }) => [key, type])).toEqual([
    [`img/${id}.webp`, "image/webp"],
    [`img/${id}-s.webp`, "image/webp"],
  ]);
  expect(state.puts[0]!.data).toEqual(IMAGE.large);
  expect(state.puts[1]!.data).toEqual(IMAGE.small);
  expect(state.reserved).toEqual([{ conn: db, size: 3, seed: id }]);
  expect(state.released).toEqual([]);
  expect(state.retries).toBe(1);
  const insert = state.queries.find(({ sql }) => sql.startsWith('insert into "images"'))!;
  expect(insert.params).toEqual([
    id,
    "image/webp",
    `img/${id}`,
    contentEtag(IMAGE.large, "image/webp"),
    contentEtag(IMAGE.small, "image/webp"),
    3,
    10,
    20,
    7,
    1_700_000_000,
  ]);
});

test("a failed second upload removes both files and releases the reservation", async () => {
  state.failPutSuffix = "-s.webp";

  await expect(saveImage(IMAGE, 7, 1_700_000_000)).rejects.toThrow("put failed");

  const key = state.puts[0]!.key.replace(/\.webp$/, "");
  const id = key.slice("img/".length);
  expect(state.deletes).toEqual([`${key}.webp`, `${key}-s.webp`]);
  expect(state.writes).toEqual([2, 2]);
  expect(state.released).toEqual([{ conn: db, size: 3, seed: id }]);
  expect(state.queries.some(({ sql }) => sql.startsWith('insert into "images"'))).toBe(false);
});

test("a failed row insert removes the uploaded files and releases the reservation", async () => {
  state.insertError = new Error("insert failed");

  await expect(saveImage(IMAGE, null, 1)).rejects.toThrow("Failed query");

  expect(state.deletes).toHaveLength(2);
  expect(state.released).toEqual([{ conn: db, size: 3, seed: expect.stringMatching(/^[0-9a-f]{32}$/) }]);
});

test("a cleanup delete failure still releases the reservation and preserves the upload error", async () => {
  state.insertError = new Error("insert failed");
  state.deleteError = new Error("delete failed");

  await expect(saveImage(IMAGE, 7, 1)).rejects.toThrow("Failed query");

  expect(state.released).toEqual([{ conn: db, size: 3, seed: expect.stringMatching(/^[0-9a-f]{32}$/) }]);
});

test("deleting an image removes its files and releases its bytes", async () => {
  state.deleteImageRows = [["img/gone", 30]];

  await deleteImage("image-a");

  expect(state.deletes).toEqual(["img/gone.webp", "img/gone-s.webp"]);
  expect(state.released).toEqual([{ conn: db, size: 30, seed: "image-a" }]);
});

test("deleting a missing image does nothing", async () => {
  await deleteImage("image-a");

  expect(state.deletes).toEqual([]);
  expect(state.released).toEqual([]);
});

test("saving a GIF stores its original bytes and dimensions without object storage", async () => {
  const data = gif(3, 4, 21);

  const id = await saveGif(data, 7);

  expect(id).toMatch(/^[0-9a-f]{32}$/);
  const insert = state.queries.find(({ sql }) => sql.startsWith('insert into "images"'))!;
  expect(insert.params[1]).toBe("image/gif");
  expect(Buffer.from(insert.params[2] as Uint8Array).equals(Buffer.from(data))).toBe(true);
  expect(insert.params.slice(3, 5)).toEqual([21, 3]);
  expect(insert.params[5]).toBe(4);
  expect(insert.params[6]).toBe(7);
  expect(state.reserved).toEqual([{ conn: tx, size: 21, seed: id }]);
  expect(state.puts).toEqual([]);
});

test("a failed GIF insert does not reserve bytes", async () => {
  state.insertError = new Error("insert failed");

  await expect(saveGif(gif(3, 4), 7)).rejects.toThrow("Failed query");

  expect(state.reserved).toEqual([]);
});

test("finding an image returns its storage key, remote address or inline bytes", async () => {
  state.imageRows = [["img/key", '"large"', '"small"', null, "image/webp", null]];
  expect(await findImage("a")).toEqual({ key: "img/key", largeEtag: '"large"', smallEtag: '"small"' });

  state.imageRows = [[null, null, null, "https://example.com/a.jpg", "image/jpeg", null]];
  expect(await findImage("a")).toEqual({ url: "https://example.com/a.jpg" });

  const data = Buffer.from([1, 2, 3]);
  state.imageRows = [[null, null, null, null, "image/gif", data]];
  expect(await findImage("a")).toEqual({ mime: "image/gif", data: new Uint8Array([1, 2, 3]) });

  state.imageRows = [[null, null, null, null, "image/gif", null]];
  expect(await findImage("a")).toBeNull();

  const lookup = state.queries.find(({ sql }) => sql.startsWith('select "key"'))!;
  expect(lookup.sql).toContain("CASE WHEN");
  expect(lookup.sql).toContain('"key" IS NULL');
  expect(lookup.sql).toContain('"url" IS NULL');
  expect(lookup.sql).toContain('THEN "data"');
});

test("a missing image is not found", async () => {
  expect(await findImage("missing")).toBeNull();
});

test("reports the bytes a user has used, or zero without a row", async () => {
  state.userRows = [[42]];
  expect(await bytesBy(7)).toBe(42);

  state.userRows = [];
  expect(await bytesBy(7)).toBe(0);
});

test("sets and clears a user's profile picture and banner", async () => {
  await setUserImage(7, "image-a");
  await setUserBanner(7, "banner-a");
  await setUserImage(7, null);

  const updates = state.queries.filter(({ sql }) => sql.startsWith('update "users"'));
  expect(updates.map(({ sql }) => sql)).toEqual([
    expect.stringContaining('"image_id" ='),
    expect.stringContaining('"banner_id" ='),
    expect.stringContaining('"image_id" ='),
  ]);
  expect(updates.map(({ params }) => params)).toEqual([
    ["image-a", 7],
    ["banner-a", 7],
    [null, 7],
  ]);
});

test("records remote artwork and hotlinked images", async () => {
  await saveRemoteArt("image-a", "https://i.scdn.co/image/abcdef");

  const art = state.queries[0]!;
  expect(art.sql).toContain('insert into "images"');
  expect(art.sql).toContain("on conflict do nothing");
  expect(art.params.slice(0, 3)).toEqual(["image-a", "image/jpeg", "https://i.scdn.co/image/abcdef"]);

  const id = await saveRemoteImage("https://example.com/a.jpg", 640, 480);
  expect(id).toMatch(/^[0-9a-f]{32}$/);
  const remote = state.queries[1]!;
  expect(remote.params.slice(0, 5)).toEqual([id, "image/jpeg", "https://example.com/a.jpg", 640, 480]);
  expect(state.retries).toBe(1);
});

test("sweeps unused pictures through the database and storage helpers", async () => {
  await sweepUnused();

  expect(state.sweeps).toHaveLength(1);
  expect(state.sweeps[0]!.conn).toBe(db);

  await state.sweeps[0]!.remove("img/stale");

  expect(state.writes).toEqual([2]);
  expect(state.deletes).toEqual(["img/stale.webp", "img/stale-s.webp"]);
});
