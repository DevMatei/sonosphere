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
  42,
  true,
  [{ slot: "frame", id: "frame.laurel", options: {} }],
  "Song",
  "Artist",
  123,
];

test("follower pages load playcounts, follow state, cosmetics and last track in one query", async () => {
  state.rows = [[personRow()]];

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
  expect(state.queries).toHaveLength(1);
  const sql = state.queries[0]!.sql.toLowerCase();
  expect(sql).toContain("left join lateral");
  expect(sql).toContain("user_equipped");
  expect(sql).toContain("user_last_scrobbles");
  expect(sql).toContain("exists");
});

test("private listeners appear without their play count unless viewing themselves", async () => {
  state.rows = [[personRow({ privateListening: true })], [personRow({ privateListening: true })]];
  const [hidden] = await repo.followerPage(9, 25, 0, 9);
  const [own] = await repo.followerPage(9, 25, 0, 2);

  expect(hidden).not.toHaveProperty("playcount");
  expect(own.playcount).toBe(42);
});
