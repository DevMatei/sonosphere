import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Tx } from "../db/client";
import { artists } from "../db/schema";
import { artistIdByMbid, updateArtistMbid } from "./artist-mbid";

type Query = { sql: string; params: unknown[] };

const state = {
  rows: [] as unknown[][],
  queries: [] as Query[],
  events: [] as string[],
  failure: null as unknown,
};

const base = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  if (state.failure) throw state.failure;
  return { rows: state.rows };
});
const tx = Object.assign(base, {
  transaction: async <T>(job: (inner: typeof base) => Promise<T>): Promise<T> => {
    state.events.push("begin");
    try {
      const result = await job(base);
      state.events.push("commit");
      return result;
    } catch (error) {
      state.events.push("rollback");
      throw error;
    }
  },
});

beforeEach(() => {
  state.rows = [];
  state.queries = [];
  state.events = [];
  state.failure = null;
});

test("artistIdByMbid returns the matching artist id", async () => {
  state.rows = [[17]];

  expect(await artistIdByMbid(tx as unknown as Tx, "mbid-a")).toBe(17);

  const [query] = state.queries;
  expect(query!.sql).toContain('select "id" from "artists" where "artists"."mbid" =');
  expect(query!.params).toEqual(["mbid-a"]);
});

test("artistIdByMbid returns undefined when no artist has the id", async () => {
  expect(await artistIdByMbid(tx as unknown as Tx, "unknown")).toBeUndefined();
});

test("updateArtistMbid claims a null id and reports the row", async () => {
  state.rows = [[3]];

  expect(await updateArtistMbid(tx as unknown as Tx, 3, { mbid: "new", spotifyId: "sp", metaAt: 10 })).toBe(true);

  expect(state.events).toEqual(["begin", "commit"]);
  const [query] = state.queries;
  expect(query!.sql).toContain('update "artists"');
  expect(query!.sql).toContain('"artists"."id" =');
  expect(query!.sql).toContain('"artists"."mbid" is null');
  expect(query!.sql).toContain("returning");
  expect(query!.params).toEqual(["new", "sp", 10, 3]);
});

test("updateArtistMbid uses the expected id it was given", async () => {
  state.rows = [[4]];

  expect(await updateArtistMbid(tx as unknown as Tx, 4, { mbid: "next" }, eq(artists.mbid, "old"))).toBe(true);

  const [query] = state.queries;
  expect(query!.sql).toContain('"artists"."mbid" =');
  expect(query!.params).toEqual(["next", 4, "old"]);
});

test("a lost row reports that the claim did not happen", async () => {
  expect(await updateArtistMbid(tx as unknown as Tx, 3, { mbid: "new" })).toBe(false);
  expect(state.events).toEqual(["begin", "commit"]);
});

test("a unique race on the artist mbid is reported as a lost claim", async () => {
  state.failure = { code: "23505", constraint_name: "artists_mbid_unique" };

  expect(await updateArtistMbid(tx as unknown as Tx, 3, { mbid: "taken" })).toBe(false);
  expect(state.events).toEqual(["begin", "rollback"]);
});

test("another constraint or error is not swallowed", async () => {
  state.failure = { code: "23505", constraint_name: "artists_name_norm_key" };
  const other = updateArtistMbid(tx as unknown as Tx, 3, { mbid: "taken" });
  await expect(other).rejects.toBeInstanceOf(Error);
  await other.catch((error) => {
    expect((error as { cause?: { constraint_name?: string } }).cause?.constraint_name).toBe("artists_name_norm_key");
  });

  state.events = [];
  state.failure = new Error("database down");
  await expect(updateArtistMbid(tx as unknown as Tx, 3, { mbid: "taken" })).rejects.toThrow("Failed query");
  expect(state.events).toEqual(["begin", "rollback"]);
});
