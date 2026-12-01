import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Link } from "./repo";

type Query = { sql: string; params: unknown[] };

const state = {
  rows: [] as unknown[][],
  queries: [] as Query[],
};

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  if (query.includes("pg_notify")) return { rows: [] };
  return { rows: state.rows };
});

mock.module("../db/client", () => ({
  db: tx,
  transact: async <T>(fn: (connection: typeof tx) => Promise<T>): Promise<T> => fn(tx),
  transactRetry: async <T>(fn: (connection: typeof tx) => Promise<T>): Promise<T> => fn(tx),
  retrySql: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
}));

const repo = await import("./repo");

const link: Link = {
  userId: 7,
  clientId: "client-a",
  spotifyId: "spotify-a",
  displayName: "Account A",
  accessToken: "access-a",
  refreshToken: "refresh-a",
  expiresAt: 200,
  cursor: 100,
  recentBefore: null,
  recentHead: null,
  recentAt: 150,
  playingAt: 160,
  importedAt: 190,
  recentSuccessAt: null,
  recentErrorAt: null,
  imported: 2,
  broken: null,
  scopes: "user-read-recently-played",
  createdAt: 100,
};

const rowValues = (row: Link) => [
  row.userId,
  row.clientId,
  row.spotifyId,
  row.displayName,
  row.accessToken,
  row.refreshToken,
  row.expiresAt,
  row.cursor,
  row.recentBefore,
  row.recentHead,
  row.recentAt,
  row.playingAt,
  row.importedAt,
  row.recentSuccessAt,
  row.recentErrorAt,
  row.imported,
  row.broken,
  row.scopes,
  row.createdAt,
];

beforeEach(() => {
  state.rows = [];
  state.queries = [];
});

test("link identity includes both the Spotify account and generation", () => {
  expect(repo.sameLink(link, { ...link })).toBe(true);
  expect(repo.sameLink(link, { ...link, spotifyId: "spotify-b" })).toBe(false);
  expect(repo.sameLink(link, { ...link, createdAt: 101 })).toBe(false);
  expect(repo.sameLink(link, null)).toBe(false);
});

test("a current link update commits and reports success", async () => {
  state.rows = [[link.userId]];

  expect(await repo.updateLink(link, { cursor: 123, imported: 3, importedAt: 194, recentSuccessAt: 194_001 })).toBe(
    true
  );

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('update "spotify_links"');
  expect(query!.sql).toContain('"spotify_links"."user_id" =');
  expect(query!.sql).toContain('"spotify_links"."spotify_id" =');
  expect(query!.sql).toContain('"spotify_links"."created_at" =');
  expect(query!.sql).toContain("returning");
  expect(query!.sql).toContain('greatest("spotify_links"."recent_success_at",');
  expect(query!.params).toEqual([123, 194, 194_001, 3, link.userId, link.spotifyId, link.createdAt]);
});

test("a stale link update affects no row and reports failure", async () => {
  expect(await repo.updateLink(link, { cursor: 999, imported: 99, importedAt: 199 })).toBe(false);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('"spotify_links"."spotify_id" =');
  expect(query!.sql).toContain('"spotify_links"."created_at" =');
  expect(query!.params).toEqual([999, 199, 99, link.userId, link.spotifyId, link.createdAt]);
});

test("failure state uses the same conditional update", async () => {
  state.rows = [[link.userId]];

  expect(await repo.updateLink(link, { broken: "revoked" })).toBe(true);
  expect(state.queries[0]!.params).toEqual(["revoked", link.userId, link.spotifyId, link.createdAt]);
  expect(state.queries[1]!.params).toEqual(["discord_watched", "7"]);
});

test("relinking advances the generation even within the same second", async () => {
  const next = { ...link, spotifyId: "spotify-b", displayName: "Account B", createdAt: 101 };
  state.rows = [rowValues(next)];

  const saved = await repo.saveLink({ ...next, createdAt: link.createdAt });

  expect(saved).toEqual(next);
  expect(state.queries).toHaveLength(2);
  const [query] = state.queries;
  expect(query!.sql).toContain('on conflict ("user_id") do update');
  expect(query!.sql).toContain("greatest(");
  expect(query!.sql).toContain('"spotify_links"."created_at" + 1');
  expect(query!.sql).toContain("returning");
});
