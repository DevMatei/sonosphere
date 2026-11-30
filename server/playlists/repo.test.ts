import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Tx } from "../db/client";

type Query = { sql: string; params: unknown[] };

const state = {
  responses: [] as unknown[][][],
  queries: [] as Query[],
  events: [] as string[],
};

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  return { rows: state.responses.shift() ?? [] };
});

mock.module("../db/client", () => ({
  db: tx,
  transact: async <T>(fn: (connection: Tx) => Promise<T>): Promise<T> => {
    state.events.push("begin");
    try {
      const result = await fn(tx as unknown as Tx);
      state.events.push("commit");
      return result;
    } catch (error) {
      state.events.push("rollback");
      throw error;
    }
  },
}));
mock.module("../http", () => ({
  fail: (status: number, key: string) => {
    throw new Error(`${status}:${key}`);
  },
  missing: (key: string) => {
    throw new Error(`404:${key}`);
  },
}));

const repo = await import("./repo");

beforeEach(() => {
  state.responses = [];
  state.queries = [];
  state.events = [];
});

test("playlistCount scopes the count to the owner", async () => {
  state.responses = [[[3]]];

  expect(await repo.playlistCount(7, "")).toBe(3);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('select count(*) from "playlists"');
  expect(query!.sql).toContain('"playlists"."user_id" =');
  expect(query!.sql).not.toContain("ILIKE");
  expect(query!.params).toEqual([7]);
});

test("playlistCount applies a case-insensitive title search", async () => {
  state.responses = [[[1]]];

  expect(await repo.playlistCount(7, "rock")).toBe(1);

  const [query] = state.queries;
  expect(query!.sql).toContain('"playlists"."title" ILIKE');
  expect(query!.sql).toContain("ESCAPE");
  expect(query!.params).toEqual([7, "%rock%"]);
});

test("playlistsOf reads the stored track count and folds the total into the page query", async () => {
  state.responses = [[[12, "Mix", "", 1, 4, 9]], []];

  expect(await repo.playlistsOf(7, 50, 0, "")).toEqual({
    items: [{ id: 12, title: "Mix", description: "", createdAt: 1, trackCount: 4, image: null }],
    total: 9,
  });

  expect(state.queries).toHaveLength(2);
  const [page, covers] = state.queries;
  expect(page!.sql).toContain('"track_count"');
  expect(page!.sql).toContain("count(*) over ()");
  expect(page!.sql).not.toContain('select count(*) from "playlist_tracks"');
  expect(covers!.sql).toContain('"playlist_tracks"."playlist_id" in');
});

test("playlistsOf counts the filtered playlists when the requested page is past the end", async () => {
  state.responses = [[], [[5]]];

  expect(await repo.playlistsOf(7, 50, 50, "rock")).toEqual({ items: [], total: 5 });

  expect(state.queries).toHaveLength(2);
  expect(state.queries[0]!.params).toEqual([7, "%rock%", 50, 50]);
  expect(state.queries[1]!.sql).toContain('select count(*) from "playlists"');
});

test("playlistsOf skips the count when the first page is empty", async () => {
  state.responses = [[]];

  expect(await repo.playlistsOf(7, 50, 0, "")).toEqual({ items: [], total: 0 });

  expect(state.queries).toHaveLength(1);
});

test("createPlaylist inserts the owner, metadata and timestamp", async () => {
  state.responses = [[[41]]];

  expect(await repo.createPlaylist(7, "Road Trip", "Songs for driving")).toBe(41);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('insert into "playlists"');
  expect(query!.sql).toContain("returning");
  expect(query!.params.slice(0, 3)).toEqual([7, "Road Trip", "Songs for driving"]);
  expect(typeof query!.params[3]).toBe("number");
});

test("createPlaylist refuses to return an id when the insert returned no row", async () => {
  await expect(repo.createPlaylist(7, "Empty", "")).rejects.toThrow("Playlist was not saved");
});

test("createFilledPlaylist inserts the playlist and its tracks in order", async () => {
  state.responses = [[[42]], []];

  expect(await repo.createFilledPlaylist(7, "Mix", "", [10, 11])).toBe(42);

  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.queries).toHaveLength(2);
  expect(state.queries[0]!.sql).toContain('insert into "playlists"');
  expect(state.queries[1]!.sql).toContain('insert into "playlist_tracks"');
  const params = state.queries[1]!.params;
  expect(params.slice(0, 3)).toEqual([42, 10, 1]);
  expect(typeof params[3]).toBe("number");
  expect(params.slice(4, 7)).toEqual([42, 11, 2]);
  expect(params[7]).toBe(params[3]);
});

test("appendTrack locks the playlist, then appends after the last position", async () => {
  state.responses = [[[5]], [[4, 3]], []];

  await repo.appendTrack(5, async () => 90);

  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.queries).toHaveLength(3);
  expect(state.queries[0]!.sql).toContain("for update");
  expect(state.queries[1]!.sql).toContain("COALESCE(MAX");
  const insert = state.queries[2]!;
  expect(insert.sql).toContain('insert into "playlist_tracks"');
  expect(insert.params.slice(0, 3)).toEqual([5, 90, 5]);
  expect(typeof insert.params[3]).toBe("number");
});

test("appendTrack refuses the 1001st entry without resolving or inserting", async () => {
  state.responses = [[[5]], [[1000, 1000]]];
  let resolved = false;

  await expect(
    repo.appendTrack(5, async () => {
      resolved = true;
      return 90;
    })
  ).rejects.toThrow("400:playlistFull");

  expect(resolved).toBe(false);
  expect(state.queries).toHaveLength(2);
  expect(state.events).toEqual(["begin", "rollback"]);
});

test("appendTrack reports a missing playlist before reading the last position", async () => {
  state.responses = [[]];

  await expect(repo.appendTrack(5, async () => 90)).rejects.toThrow("404:playlistNotFound");

  expect(state.queries).toHaveLength(1);
  expect(state.events).toEqual(["begin", "rollback"]);
});

test("moveEntry moves an entry to the end when the target is past the list", async () => {
  state.responses = [[], [[11], [22], [33]], []];

  expect(await repo.moveEntry(5, 11, 99)).toBe(true);

  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.queries).toHaveLength(3);
  expect(state.queries[0]!.sql).toContain("for update");
  const update = state.queries[2]!;
  expect(update.sql).toContain("unnest(");
  expect(update.params).toContainEqual([22, 33, 11]);
});

test("moveEntry reports an entry that is not on the playlist without updating", async () => {
  state.responses = [[], [[11], [22]]];

  expect(await repo.moveEntry(5, 99, 1)).toBe(false);

  expect(state.queries).toHaveLength(2);
  expect(state.events).toEqual(["begin", "commit"]);
});
