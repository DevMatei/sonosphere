import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Tx } from "../db/client";
import type { LeaderPage, ListenerEntry } from "../../shared/home";

type Query = { sql: string; params: unknown[] };
type Row = unknown[];

const state = {
  json: new Map<string, unknown>(),
  writes: [] as { key: string; value: unknown; ttl: number }[],
  queries: [] as Query[],
  week: { now: 5, before: 8 },
  tagRows: [] as Row[],
  usedTags: 0,
  popularTagRows: [] as Row[],
  siteTotalsRows: [] as Record<string, unknown>[],
  followRows: [] as Row[],
  cosmeticRows: [] as Row[],
  friendLoveRows: [] as Row[],
  lovedRows: [] as Row[],
  listenerRows: [] as Row[],
  windowDevotedRows: [] as Row[],
  devotedRows: [] as Row[],
  devotionRows: [] as Row[],
  loveRows: [] as Row[],
  failures: [] as string[],
  captured: [] as unknown[],
  lock: true,
};

const proxy = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  const text = query.replace(/\s+/g, " ");
  if (text.includes("pg_class") && state.failures.includes("raw")) throw new Error("statistics unavailable");
  const rows = (): Row[] => {
    if (text.includes('from "tags"') && text.includes('"taggers"')) return state.tagRows;
    if (text.includes('select count(*) from "tags"')) return [[state.usedTags]];
    if (text.includes('from "tags"') && text.includes("order by")) return state.popularTagRows;
    if (text.includes("count(*) filter") && text.includes('"scrobbles"."played_at"')) {
      return [[state.week.now, state.week.before]];
    }
    if (text.includes("pg_class")) return state.siteTotalsRows as unknown as Row[];
    if (text.includes('"friend_loves_page"')) return state.friendLoveRows;
    if (text.includes('from "follows"') && text.includes('"follows"."followee_id"')) return state.followRows;
    if (text.includes('from "user_equipped"')) return state.cosmeticRows;
    if (text.startsWith('select "track_id" from "loved_tracks"')) return state.lovedRows;
    if (text.includes("listener_stats")) return state.listenerRows;
    if (text.includes('from "scrobbles"') && text.includes('group by "scrobbles"."user_id", "scrobbles"."artist_id"')) {
      return state.windowDevotedRows;
    }
    if (text.includes('from "scrobbles"') && text.includes('group by "scrobbles"."user_id"')) {
      return state.devotionRows;
    }
    if (text.includes('from "user_artists"') && text.includes("distinct on")) return state.devotedRows;
    if (text.includes('from "users"') && text.includes('from "user_tracks"') && text.includes('from "user_artists"')) {
      return state.devotionRows;
    }
    if (text.includes('from "loved_tracks"') && text.includes("group by")) return state.loveRows;
    throw new Error(`Unexpected query: ${text}`);
  };
  return { rows: rows() };
});

const tx = proxy as unknown as Tx;

mock.module("../db/client", () => ({
  db: proxy,
  retrySql: async <T>(fn: () => Promise<T>) => fn(),
  transact: async <T>(fn: (tx: Tx) => Promise<T>) => fn(tx),
}));
const actualKv = await import("../kv");

mock.module("../kv", () => ({
  ...actualKv,
  getJson: async (key: string) => state.json.get(key) ?? null,
  setJson: async (key: string, value: unknown, ttl: number) => {
    state.json.set(key, value);
    state.writes.push({ key, value, ttl });
  },
  exclusive: async (_key: string, _ttl: number, job: () => Promise<unknown>) => (state.lock ? job() : null),
}));
mock.module("@sentry/bun", () => ({
  captureException: (error: unknown) => {
    state.captured.push(error);
  },
}));

const {
  friendLoves,
  leaderPage,
  leaderboard,
  openFollowees,
  popularTags,
  siteTotals,
  tagChart,
  usedTagCount,
  warmStandings,
  weekTotals,
} = await import("./repo");

const user = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  username: `user${id}`,
  realname: "",
  country: "",
  image: null,
  showCosmetics: true,
  usernameFont: "default" as const,
  profileAccent: null,
  profileAccentEnd: null,
  ...over,
});

const publicRow = (id: number): Row => [true, "default", null, null, id, `user${id}`, "", "", null];

const listeners = (count: number): ListenerEntry[] =>
  Array.from({ length: count }, (_, index) => ({
    ...user(index + 1),
    seconds: 1000 - index,
    plays: 500 - index,
    artists: 100 - index,
    value: 1000 - index,
  }));

const standings = (count = 7) => ({
  totals: { seconds: 9_000, plays: 4_000, listeners: count },
  listeners: {
    seconds: listeners(count),
    plays: [...listeners(count)].sort((a, b) => b.plays - a.plays),
    artists: [...listeners(count)].sort((a, b) => b.artists - a.artists),
  },
  fans: Array.from({ length: count }, (_, index) => ({
    ...user(index + 1),
    value: 100 - index,
    artist: `Artist ${index + 1}`,
    share: 0.5,
  })),
  loves: Array.from({ length: count }, (_, index) => ({ ...user(index + 1), value: 50 - index })),
});

beforeEach(() => {
  state.json = new Map();
  state.writes = [];
  state.queries = [];
  state.week = { now: 5, before: 8 };
  state.tagRows = [];
  state.usedTags = 0;
  state.popularTagRows = [];
  state.siteTotalsRows = [];
  state.followRows = [];
  state.cosmeticRows = [];
  state.friendLoveRows = [];
  state.lovedRows = [];
  state.listenerRows = [];
  state.windowDevotedRows = [];
  state.devotedRows = [];
  state.devotionRows = [];
  state.loveRows = [];
  state.failures = [];
  state.captured = [];
  state.lock = true;
});

test("week totals are queried once and then served from the cache", async () => {
  expect(await weekTotals(7, 200, 100)).toEqual({ now: 5, before: 8 });
  expect(state.writes[0]).toEqual({ key: "home:week:7", value: { now: 5, before: 8 }, ttl: 60_000 });
  const before = state.queries.length;

  expect(await weekTotals(7, 200, 100)).toEqual({ now: 5, before: 8 });
  expect(state.queries).toHaveLength(before);
});

test("week totals wait out another process' lease and still compute", async () => {
  state.lock = false;

  expect(await weekTotals(7, 200, 100)).toEqual({ now: 5, before: 8 });
  expect(state.writes).toEqual([{ key: "home:week:7", value: { now: 5, before: 8 }, ttl: 60_000 }]);
});

test("tag charts read the maintained tagger counts", async () => {
  state.tagRows = [["rock", 10, 3]];
  state.popularTagRows = [["rock", 10]];
  state.usedTags = 42;

  expect(await tagChart(5, 5)).toEqual([{ name: "rock", count: 10, taggers: 3 }]);
  expect(await popularTags(18)).toEqual([{ name: "rock", count: 10 }]);
  expect(await usedTagCount()).toBe(42);

  expect(state.queries[0]!.sql).toContain('"taggers"');
  expect(state.queries[0]!.params).toEqual([5, 5]);
  expect(state.queries[1]!.params).toEqual([18]);
  expect(state.queries[2]!.sql).toContain('where "tags"."use_count" > 0');
});

test("site totals use table statistics and cache for a day", async () => {
  state.siteTotalsRows = [{ scrobbles: 12_345, users: 99, artists: 88, tracks: 777 }];

  expect(await siteTotals()).toEqual({ scrobbles: 12_345, users: 99, artists: 88, tracks: 777 });
  expect(state.queries[0]!.sql.match(/reltuples >= 0/g)).toHaveLength(4);
  expect(state.writes[0]).toMatchObject({ key: "site-totals:v2", ttl: 24 * 60 * 60_000 });
  const before = state.queries.length;

  expect(await siteTotals()).toEqual({ scrobbles: 12_345, users: 99, artists: 88, tracks: 777 });
  expect(state.queries).toHaveLength(before);
});

test("stale site totals are served while a background refresh runs", async () => {
  state.json.set("site-totals:v2", {
    totals: { scrobbles: 1, users: 2, artists: 3, tracks: 4 },
    refreshedAt: Date.now() - 31 * 60_000,
  });
  state.siteTotalsRows = [{ scrobbles: 2, users: 3, artists: 4, tracks: 5 }];

  expect(await siteTotals()).toEqual({ scrobbles: 1, users: 2, artists: 3, tracks: 4 });
  await Bun.sleep(10);

  expect(state.writes.at(-1)).toMatchObject({
    key: "site-totals:v2",
    value: { totals: { scrobbles: 2, users: 3, artists: 4, tracks: 5 } },
  });
});

test("a failed background refresh keeps the stale totals and reports the error", async () => {
  state.json.set("site-totals:v2", {
    totals: { scrobbles: 1, users: 2, artists: 3, tracks: 4 },
    refreshedAt: Date.now() - 31 * 60_000,
  });
  state.siteTotalsRows = [];
  state.failures.push("raw");

  expect(await siteTotals()).toEqual({ scrobbles: 1, users: 2, artists: 3, tracks: 4 });
  await Bun.sleep(10);

  expect(state.writes).toHaveLength(0);
  expect(state.captured).toHaveLength(1);
});

test("followees are decorated with their equipped cosmetics", async () => {
  state.followRows = [publicRow(2)];

  const rows = await openFollowees(7);

  expect(rows).toEqual([{ ...user(2), cosmetics: [] }]);
  expect(state.queries[0]!.sql).toContain('"follows"."follower_id"');
  expect(state.queries[0]!.sql).toContain('order by "follows"."created_at" desc');
  expect(state.queries[0]!.sql).toContain("limit");
  expect(state.queries[0]!.params).toContain(100);
  expect(state.queries[1]!.sql).toContain('from "user_equipped"');
});

test("friend loves pass through when the viewer's own loves do not matter", async () => {
  state.friendLoveRows = [[9, "Song", 180, "Artist", "Album", "cover", 100, "friend", null]];
  state.lovedRows = [[9]];

  const rows = await friendLoves(7, 8);

  expect(state.queries[0]!.sql).toContain('"loved_tracks"."created_at" >=');
  expect(state.queries[0]!.sql).toContain("join lateral");
  expect(rows).toEqual([
    {
      id: 9,
      title: "Song",
      duration: 180,
      artist: "Artist",
      album: "Album",
      image: "cover",
      lovedAt: 100,
      user: "friend",
      userImage: null,
      loved: 1,
    },
  ]);
});

test("leaderboards and their pages slice the cached standings", async () => {
  state.json.set("leaderboards:v3:7day", state.json.get("leaderboards:v3:7day") ?? standings());

  const board = await leaderboard("7day");
  expect(board.totals).toEqual({ seconds: 9_000, plays: 4_000, listeners: 7 });
  expect(board.seconds.map((entry) => entry.id)).toEqual([1, 2, 3, 4, 5]);
  expect(board.plays.map((entry) => entry.id)).toEqual([1, 2, 3, 4, 5]);
  expect(board.artists.map((entry) => entry.id)).toEqual([1, 2, 3, 4, 5]);
  expect(board.loves).toHaveLength(5);
  expect(board.devoted).toHaveLength(5);

  const hours = (await leaderPage("hours", "7day", { limit: 3, page: 2, offset: 3 })) as LeaderPage & {
    board: "hours";
  };
  expect(hours).toMatchObject({ period: "7day", limit: 3, page: 2, offset: 3, total: 7 });
  expect(hours.items.map((entry) => entry.id)).toEqual([4, 5, 6]);

  const fans = (await leaderPage("fans", "7day", { limit: 2, page: 1, offset: 0 })) as LeaderPage & { board: "fans" };
  expect(fans.total).toBe(7);
  expect(fans.items.map((entry) => entry.id)).toEqual([1, 2]);
  expect(fans.items[0]).toMatchObject({ artist: "Artist 1", share: 0.5 });

  const loves = (await leaderPage("loves", "7day", { limit: 10, page: 1, offset: 0 })) as LeaderPage & {
    board: "loves";
  };
  expect(loves.items.map((entry) => entry.value)).toEqual([50, 49, 48, 47, 46, 45, 44]);

  expect(state.queries).toEqual([]);
});

test("a cold leaderboard build ranks listeners, fans and loves and caches them", async () => {
  state.listenerRows = [[9_000, 4_000, 1, true, "default", null, null, 1, "user1", "", "", null, 1_000, 500, 100]];
  state.devotedRows = [[true, "default", null, null, 1, "user1", "", "", null, 500, "Artist 1"]];
  state.loveRows = [[true, "default", null, null, 1, "user1", "", "", null, 50]];
  state.devotionRows = [[1, 5_000]];

  const board = await leaderboard("overall");

  expect(board).toMatchObject({
    period: "overall",
    totals: { seconds: 9_000, plays: 4_000, listeners: 1 },
  });
  expect(board.seconds).toMatchObject([{ ...user(1), value: 1_000 }]);
  expect(board.artists[0]).toMatchObject({ id: 1, value: 100 });
  expect(board.devoted[0]).toMatchObject({ id: 1, artist: "Artist 1", value: 500, share: 0.1 });
  expect(board.loves[0]).toMatchObject({ id: 1, value: 50 });
  expect(state.writes.at(-1)).toMatchObject({ key: "leaderboards:v3:overall", ttl: 3_600_000 });

  const totals = state.queries.find((query) => query.sql.includes('"track_plays"'))!;
  expect(totals.sql).toContain('"artist_plays"');
  expect(totals.sql).toContain("left join");
  expect(totals.sql.match(/group by/gi)).toHaveLength(2);
  expect(totals.params).toContain(1);
});

test("a windowed leaderboard bounds devotion to the ranked listeners", async () => {
  state.listenerRows = [[9_000, 4_000, 1, true, "default", null, null, 1, "user1", "", "", null, 1_000, 500, 100]];
  state.windowDevotedRows = [[true, "default", null, null, 1, "user1", "", "", null, 500, "Artist 1"]];
  state.devotionRows = [[1, 5_000]];
  state.loveRows = [[true, "default", null, null, 1, "user1", "", "", null, 50]];

  const board = await leaderboard("7day");

  expect(board.devoted[0]).toMatchObject({ id: 1, artist: "Artist 1", share: 0.1 });
  expect(state.writes.at(-1)).toMatchObject({ key: "leaderboards:v3:7day", ttl: 600_000 });
  const fanQuery = state.queries.find((query) =>
    query.sql.includes('group by "scrobbles"."user_id", "scrobbles"."artist_id"')
  )!;
  expect(fanQuery.sql).toContain('"scrobbles"."user_id" in');
  expect(fanQuery.params).toContain(1);
});

test("a cold leaderboard without the build lock reports that it is warming", async () => {
  state.lock = false;

  await expect(leaderboard("7day")).rejects.toMatchObject({ status: 503, key: "leaderboardWarming" });
  expect(state.queries).toEqual([]);
});

test("warmStandings reads every cached period without querying", async () => {
  for (const period of ["7day", "1month", "12month", "overall"]) {
    state.json.set(`leaderboards:v3:${period}`, standings());
  }

  await warmStandings();

  expect(state.queries).toEqual([]);
});
