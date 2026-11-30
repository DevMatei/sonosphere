import { beforeEach, expect, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pg-proxy";
import { albumTracks, tracks } from "../db/schema";
import type { Tx } from "../db/client";
import { movePairs, moveRefsTx } from "./moves";

type Query = { sql: string; params: unknown[] };

const state = { queries: [] as Query[] };
const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  return { rows: [] };
});

beforeEach(() => {
  state.queries = [];
});

test("movePairs keeps the source and target positions together", async () => {
  await tx.execute(movePairs([{ source: 3, target: 9 }]));

  const [query] = state.queries;
  expect(query!.sql).toContain("unnest(");
  expect(query!.sql).toContain("AS move(source, target)");
  expect(query!.params).toEqual([[3], [9]]);
});

test("moveRefsTx re-points every matching reference in one statement", async () => {
  await moveRefsTx(tx as unknown as Tx, movePairs([{ source: 1, target: 2 }]), tracks.albumId);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  const sql = query!.sql.toLowerCase();
  expect(sql).toContain('update "tracks" as ref set "album_id" = move.target');
  expect(sql).toContain("from unnest(");
  expect(sql).toContain('where ref."album_id" = move.source and true');
  expect(sql).not.toContain("not exists");
  expect(sql).not.toContain("delete from");
  expect(query!.params).toEqual([[1], [2]]);
});

test("a scope narrows which references move", async () => {
  await moveRefsTx(tx as unknown as Tx, movePairs([{ source: 1, target: 2 }]), tracks.albumId, eq(tracks.artistId, 7));

  const [query] = state.queries;
  expect(query!.sql.toLowerCase()).toContain('ref."album_id" = move.source and "tracks"."artist_id" =');
  expect(query!.params).toEqual([[1], [2], 7]);
});

test("unique references only move when the target does not already have the row", async () => {
  await moveRefsTx(tx as unknown as Tx, movePairs([{ source: 1, target: 2 }]), albumTracks.albumId, sql`true`, [
    albumTracks.trackId,
  ]);

  expect(state.queries).toHaveLength(2);
  const update = state.queries[0]!;
  expect(update.sql.toLowerCase()).toContain("not exists");
  expect(update.sql.toLowerCase()).toContain('saved."track_id" is not distinct from ref."track_id"');
  expect(update.sql).toContain('saved."album_id" = move.target');
  expect(update.sql).toContain('ref."album_id" = move.source');

  const remove = state.queries[1]!;
  const removeSql = remove.sql.toLowerCase();
  expect(removeSql).toContain('delete from "album_tracks" as ref using unnest(');
  expect(removeSql).toContain('where ref."album_id" = move.source and true');
  expect(remove.params).toEqual([[1], [2]]);
});
