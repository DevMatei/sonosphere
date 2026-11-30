import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pg-proxy";
import { albums, artists, tracks } from "../db/schema";

type Query = { sql: string; params: unknown[] };

const queries: Query[] = [];
const db = drizzle(async (sql, params) => {
  queries.push({ sql, params });
  return { rows: [] };
});

const { playImage, trackImage } = await import("./art");

const last = () => queries[queries.length - 1]!;

test("trackImage falls back from the joined album to the artist", async () => {
  await db
    .select({ image: trackImage() })
    .from(tracks)
    .innerJoin(albums, eq(albums.id, tracks.albumId))
    .innerJoin(artists, eq(artists.id, tracks.artistId));

  const query = last();
  expect(query.sql).toContain('COALESCE("albums"."image_id", "artists"."image_id")');
  expect(query.sql).not.toContain("SELECT own.image_id");
  expect(query.params).toEqual([]);
});

test("playImage prefers the filed album, then the track's own album, then the artist", async () => {
  await db
    .select({ image: playImage() })
    .from(tracks)
    .innerJoin(albums, eq(albums.id, tracks.albumId))
    .innerJoin(artists, eq(artists.id, tracks.artistId));

  const query = last();
  const sql = query.sql.replace(/\s+/g, " ");
  expect(sql).toContain(
    'COALESCE( "albums"."image_id", (SELECT own.image_id FROM "albums" own WHERE own.id = "tracks"."album_id"), "artists"."image_id" )'
  );
  expect(query.params).toEqual([]);
});
