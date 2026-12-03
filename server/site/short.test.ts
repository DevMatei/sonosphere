import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Viewer } from "../http";

type Query = { sql: string; params: unknown[] };
type Result = { artist?: string; album?: string; track?: string; user?: string; move?: number };

const state = {
  queries: [] as Query[],
  result: {} as Result,
  moves: [] as { from: number; to: number }[],
  user: null as Viewer | null,
};

const proxy = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  if (query.includes('from "albums"')) {
    return { rows: state.result.album ? [[state.result.album, state.result.artist ?? "Artist"]] : [] };
  }
  if (query.includes('from "tracks"')) {
    return { rows: state.result.track ? [[state.result.track, state.result.artist ?? "Artist"]] : [] };
  }
  if (query.includes('from "artists"')) {
    return { rows: state.result.artist ? [[state.result.artist]] : [] };
  }
  if (query.includes('from "users"')) {
    return { rows: state.result.user ? [[state.result.user]] : [] };
  }
  if (query.includes('from "catalogue_moves"')) {
    if (query.includes('select "from_id", "to_id"')) {
      return { rows: state.moves.map(({ from, to }) => [from, to]) };
    }
    return { rows: state.result.move === undefined ? [] : [[state.result.move]] };
  }
  throw new Error(`Unexpected query: ${query}`);
});

mock.module("../db/client", () => ({
  db: proxy,
  retrySql: async <T>(fn: () => Promise<T>) => fn(),
  transact: async <T>(fn: (tx: unknown) => Promise<T>) => fn(proxy),
}));
mock.module("../mail", () => ({ SITE_URL: "https://sonosphere.test" }));
mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: state.user, actor: state.user }),
  impersonating: () => false,
  tokenOf: () => "",
}));
mock.module("./roles", () => ({
  isStaff: () => false,
  isAdmin: () => false,
  configAdminIds: async () => [],
}));
mock.module("./audit", () => ({ audit: async () => {} }));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));

const { currentId, currentIds, router } = await import("./short");

const request = (path: string) => router.handle(new Request(`https://sonosphere.test${path}`));

beforeEach(() => {
  state.queries = [];
  state.result = {};
  state.moves = [];
  state.user = null;
});

test("a username short link redirects to the profile without caching", async () => {
  const response = await request("/api/short/ada");

  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("https://sonosphere.test/user/ada");
  expect(response.headers.get("cache-control")).toBe("no-store");
});

test("the discord short link goes to the server invite", async () => {
  const response = await request("/api/short/Discord");

  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("https://discord.gg/sonosphere");
});

test("a numeric user code resolves to the current username", async () => {
  state.result.user = "ada";
  const response = await request("/api/short/u/a");

  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("https://sonosphere.test/user/ada");
  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.params).toEqual([10, false]);
});

test("unknown, banned and malformed user codes fall back to the user path", async () => {
  for (const path of ["/api/short/u/not!", "/api/short/u/0", "/api/short/u/zzzzzz"]) {
    const response = await request(path);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`https://sonosphere.test${path.replace("/api/short", "")}`);
  }
  expect(state.queries).toHaveLength(0);

  state.result.user = undefined;
  const missing = await request("/api/short/u/4");
  expect(missing.headers.get("location")).toBe("https://sonosphere.test/u/4");
});

test("artist, album and track codes redirect to their catalogue pages with a short cache", async () => {
  state.result.artist = "Radio Head";
  let response = await request("/api/short/a/2");
  expect(response.headers.get("location")).toBe("https://sonosphere.test/music/Radio+Head");
  expect(response.headers.get("cache-control")).toBe("public, max-age=60");

  state.result = { artist: "Radio Head", album: "OK Computer" };
  response = await request("/api/short/r/2");
  expect(response.headers.get("location")).toBe("https://sonosphere.test/music/Radio+Head/OK+Computer");

  state.result = { artist: "Radio Head", track: "Airbag" };
  response = await request("/api/short/t/2");
  expect(response.headers.get("location")).toBe("https://sonosphere.test/music/Radio+Head/_/Airbag");
});

test("merged catalogue entries redirect to their new home", async () => {
  state.result = { move: 42, artist: "Renamed" };

  const response = await request("/api/short/a/2");

  expect(response.headers.get("location")).toBe("https://sonosphere.test/music/Renamed");
  expect(state.queries[0]!.sql).toContain("catalogue_moves");
  expect(state.queries[0]!.params).toEqual(["artist", 2, 2]);
});

test("unknown kinds, malformed codes and missing entries fall back to a 404-shaped path", async () => {
  for (const path of ["/api/short/z/2", "/api/short/a/not!", "/api/short/a/zzzzzz"]) {
    const response = await request(path);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`https://sonosphere.test${path.replace("/api/short", "")}`);
    expect(response.headers.get("cache-control")).toBe("no-store");
  }

  const missing = await request("/api/short/a/2");
  expect(missing.headers.get("location")).toBe("https://sonosphere.test/a/2");
});

test("catalogue move helpers return targets and leave absent ids alone", async () => {
  expect(await currentId("artist", 3)).toBe(3);
  state.result.move = 8;
  expect(await currentId("artist", 3)).toBe(8);

  state.moves = [{ from: 3, to: 8 }];
  state.result = {};
  expect(await currentIds("artist", [1, 3, 4])).toEqual(
    new Map([
      [1, 1],
      [3, 8],
      [4, 4],
    ])
  );

  state.queries = [];
  expect(await currentIds("artist", [])).toEqual(new Map());
  expect(state.queries).toHaveLength(0);
});
