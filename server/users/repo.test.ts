import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";

type Query = { sql: string; params: unknown[] };

const state = {
  rows: [] as unknown[][],
  queries: [] as Query[],
};

const db = drizzle(async (sql, params) => {
  state.queries.push({ sql, params });
  return { rows: state.rows.shift() ?? [] };
});

mock.module("../db/client", () => ({
  db,
  transact: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
  retrySql: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
}));

const repo = await import("./repo");

beforeEach(() => {
  state.rows = [];
  state.queries = [];
});

test("profile counts read follows, shouts, loved tracks and journals in one query", async () => {
  state.rows = [[{ followers: 3, following: 4, shouts: 5, loved: 6, journals: 7 }]];

  expect(await repo.profileCounts(9)).toEqual({
    followers: 3,
    following: 4,
    shouts: 5,
    loved: 6,
    journals: 7,
  });
  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.sql.toLowerCase()).toContain('from "follows"');
  expect(state.queries[0]!.sql.toLowerCase()).toContain('from "shouts"');
  expect(state.queries[0]!.sql).toContain("u.banned = false");
});

test("follow state derives both directions from one follows lookup", async () => {
  state.rows = [
    [
      [9, 2],
      [2, 9],
    ],
  ];

  expect(await repo.followState(9, 2)).toEqual({ following: true, followsYou: true });
  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.sql).toContain('from "follows"');
});

test("follow state is false when neither direction follows", async () => {
  expect(await repo.followState(9, 2)).toEqual({ following: false, followsYou: false });
  expect(state.queries).toHaveLength(1);
});

test("listening fanout checks current relationships and visibility for watching viewers", async () => {
  state.rows = [[[9]], [[9]]];

  expect(await repo.followersWatchingListening([2, 3], [9, 10], false)).toEqual([9]);
  expect(await repo.followersWatchingListening([2], [9], true)).toEqual([9]);

  const [activity, profile] = state.queries;
  expect(activity!.sql).toContain('select distinct "follows"."follower_id"');
  expect(activity!.sql).toContain('"users"."private_listening"');
  expect(activity!.sql).toContain('"users"."hide_recent"');
  expect(activity!.sql).toContain('"users"."banned"');
  expect(activity!.params).toEqual([2, 3, 9, 10, false, false, false]);
  expect(profile!.params).toEqual([2, 9]);
});

const personRow = (overrides: { privateListening?: boolean; id?: number } = {}) => [
  true,
  "default",
  null,
  null,
  overrides.id ?? 2,
  "ada",
  "Ada",
  "US",
  "pic",
  overrides.privateListening ?? false,
  true,
  [{ slot: "frame", id: "frame.laurel", options: {} }],
  "Song",
  "Artist",
  123,
];

test("follower pages load follow state, cosmetics and last track in one query and batch the playcounts", async () => {
  state.rows = [[personRow()], [[2, 42]]];

  const [person] = await repo.followerPage(9, 25, 0, 9);

  expect(person).toEqual({
    cosmetics: [{ slot: "frame", id: "frame.laurel", options: {} }],
    showCosmetics: true,
    usernameFont: "default",
    profileAccent: null,
    profileAccentEnd: null,
    id: 2,
    username: "ada",
    realname: "Ada",
    country: "US",
    image: "pic",
    playcount: 42,
    isFollowing: true,
    lastTrack: { title: "Song", artist: "Artist", playedAt: 123 },
  });
  expect(state.queries).toHaveLength(2);
  expect(state.queries[1]!.sql).toContain('from "user_tracks"');
  const sql = state.queries[0]!.sql.toLowerCase();
  expect(sql).toContain("left join lateral");
  expect(sql).toContain("user_equipped");
  expect(sql).toContain("user_last_scrobbles");
  expect(sql).toContain("exists");
});

test("tag usage pages count the filtered rows in the same query", async () => {
  state.rows = [[["shoegaze", 4, 2]]];

  expect(await repo.tagsUsedBy(9, 25, 0)).toEqual({
    items: [{ name: "shoegaze", count: 4 }],
    total: 2,
  });
  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.sql.toLowerCase()).toContain("count(*) over ()");
  expect(state.queries[0]!.sql).toContain('order by "usage"."tag_use_count" desc');
});

test("an empty tag page past the end still reports the total", async () => {
  state.rows = [[], [[6]]];

  expect(await repo.tagsUsedBy(9, 25, 100)).toEqual({ items: [], total: 6 });
  expect(state.queries).toHaveLength(2);
});

test("follower and following counts share one cached lookup", async () => {
  state.rows = [[{ followers: 4, following: 5 }]];

  const [followers, following] = await Promise.all([repo.followerCount(101), repo.followingCount(101)]);

  expect([followers, following]).toEqual([4, 5]);
  expect(await repo.followCounts(101)).toEqual({ followers: 4, following: 5 });
  expect(state.queries).toHaveLength(1);
});

test("following and unfollowing forget cached counts", async () => {
  state.rows = [[{ followers: 0, following: 0 }], [[2]], [{ followers: 1, following: 0 }]];
  expect(await repo.followerCount(102)).toBe(0);
  expect(await repo.follow(101, 102)).toBe(true);
  expect(await repo.followerCount(102)).toBe(1);

  state.rows = [[{ followers: 0, following: 0 }], []];
  await repo.unfollow(101, 102);
  expect(await repo.followerCount(102)).toBe(0);
  expect(state.queries).toHaveLength(5);
});

test("private listeners appear without their play count unless viewing themselves", async () => {
  state.rows = [[personRow({ privateListening: true })], [personRow({ privateListening: true })], [[2, 42]]];
  const [hidden] = await repo.followerPage(9, 25, 0, 9);
  const [own] = await repo.followerPage(9, 25, 0, 2);

  expect(hidden).not.toHaveProperty("playcount");
  expect(own.playcount).toBe(42);
  expect(state.queries).toHaveLength(3);
});
