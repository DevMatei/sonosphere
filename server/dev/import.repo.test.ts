import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Tx } from "../db/client";
import type { Writer } from "./import.repo";

type Query = { sql: string; params: unknown[] };

const state = {
  rows: [] as unknown[][],
  queries: [] as Query[],
  events: [] as string[],
  converted: [] as Buffer[],
  saved: [] as unknown[],
  convertError: false,
  saveError: false,
};

const db = drizzle(async (sql, params) => {
  state.queries.push({ sql, params });
  return { rows: state.rows.shift() ?? [] };
});

mock.module("../db/client", () => ({
  db,
  transact: async <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => {
    state.events.push("begin");
    try {
      const result = await fn(db as unknown as Tx);
      state.events.push("commit");
      return result;
    } catch (error) {
      state.events.push("rollback");
      throw error;
    }
  },
}));
mock.module("../catalog/repo", () => ({
  getOrCreateArtistTx: async (_tx: Tx, name: string) => {
    state.events.push(`artist:${name}`);
    return 11;
  },
  getOrCreateAlbumTx: async (_tx: Tx, artistId: number, title: string) => {
    state.events.push(`album:${artistId}:${title}`);
    return 12;
  },
  getOrCreateTrackTx: async (
    _tx: Tx,
    artistId: number,
    title: string,
    duration: number,
    albumId: number | null,
    position?: number
  ) => {
    state.events.push(`track:${artistId}:${title}:${duration}:${albumId}:${position}`);
    return 13;
  },
}));
mock.module("../tags/repo", () => ({
  getOrCreateTagTx: async (_tx: Tx, name: string) => {
    state.events.push(`tag:${name}`);
    return 14;
  },
}));
mock.module("../images/process", () => ({
  convert: async (data: Buffer) => {
    state.converted.push(data);
    if (state.convertError) throw new Error("not an image");
    return { data, width: 1, height: 1 };
  },
}));
mock.module("../images/repo", () => ({
  saveImage: async (image: unknown, uploaderId: number | null, at: number) => {
    state.saved.push(image, uploaderId, at);
    if (state.saveError) throw new Error("storage failed");
    return "image-id";
  },
}));

const repo = await import("./import.repo");

const load = <T>(fn: (w: Writer) => T) => repo.load(fn);

beforeEach(() => {
  state.rows = [];
  state.queries = [];
  state.events = [];
  state.converted = [];
  state.saved = [];
  state.convertError = false;
  state.saveError = false;
});

test("imported reports whether the import marker exists", async () => {
  state.rows = [[["import"]]];
  expect(await repo.imported()).toBe(true);
  expect(state.queries[0]!.sql).toContain('from "meta"');
  expect(state.queries[0]!.params).toEqual(["import", 1]);

  state.rows = [];
  expect(await repo.imported()).toBe(false);
});

test("catalogue getters delegate to the shared create helpers", async () => {
  const result = await load(async (w) => ({
    artist: await w.artist("Glass Harbor"),
    album: await w.album(11, "Tides"),
    track: await w.track(11, "Echoes", 240, 12, 3),
    tag: await w.tag("shoegaze"),
  }));

  expect(result).toEqual({ artist: 11, album: 12, track: 13, tag: 14 });
  expect(state.events).toEqual([
    "begin",
    "artist:Glass Harbor",
    "album:11:Tides",
    "track:11:Echoes:240:12:3",
    "tag:shoegaze",
    "commit",
  ]);
});

test("albumArtist returns the stored artist or undefined", async () => {
  state.rows = [[[11]]];
  expect(await load((w) => w.albumArtist(12))).toBe(11);

  state.rows = [];
  expect(await load((w) => w.albumArtist(99))).toBeUndefined();
});

test("raiseBase never lowers a total and keeps plays at least listeners", async () => {
  state.rows = [[[10, 20]]];
  await load((w) => w.raiseBase("artists", 11, 5, 50));

  expect(state.queries[1]!.sql).toContain('update "artists"');
  expect(state.queries[1]!.params).toEqual([10, 50, 11]);

  state.rows = [[[10, 20]]];
  await load((w) => w.raiseBase("albums", 12, 30, 0));
  expect(state.queries[3]!.params).toEqual([30, 30, 12]);
});

test("raiseBase does nothing when the row is gone", async () => {
  state.rows = [];
  await load((w) => w.raiseBase("tracks", 99, 1, 2));

  expect(state.queries).toHaveLength(1);
});

test("conditional setters only overwrite when asked", async () => {
  await load(async (w) => {
    await w.setTrackAlbum(13, 12, true);
    await w.setTrackAlbum(13, 12, false);
    await w.setDuration(13, 240, true);
    await w.setDuration(13, 241, false);
    await w.setReleaseDate(12, "2024-01-03", true);
    await w.setReleaseDate(12, null, false);
  });

  const [albumIfNone, albumAlways, durationIfNone, durationAlways, releaseIfNone, releaseAlways] = state.queries;
  expect(albumIfNone!.sql).toContain('"tracks"."album_id" is null');
  expect(albumIfNone!.params).toEqual([12, 13]);
  expect(albumAlways!.sql).not.toContain("is null");
  expect(albumAlways!.params).toEqual([12, 13]);

  expect(durationIfNone!.sql).toContain('"tracks"."duration" =');
  expect(durationIfNone!.params).toEqual([240, 13, 0]);
  expect(durationAlways!.params).toEqual([241, 13]);

  expect(releaseIfNone!.sql).toContain('"albums"."release_date" is null');
  expect(releaseIfNone!.params).toEqual(["2024-01-03", 12]);
  expect(releaseAlways!.params).toEqual([null, 12]);
});

test("similar artists and taggings are inserted idempotently", async () => {
  await load(async (w) => {
    await w.addSimilar(11, 15, 0.9);
    await w.addTagging(14, "artist", 11, 80, 100);
    await w.addWiki("artist", 11, "Words", 100);
  });

  expect(state.queries[0]!.sql).toContain('insert into "similar_artists"');
  expect(state.queries[0]!.sql).toContain("on conflict");
  expect(state.queries[0]!.params.slice(0, 3)).toEqual([11, 15, 0.9]);

  expect(state.queries[1]!.sql).toContain('insert into "taggings"');
  expect(state.queries[1]!.sql).toContain("on conflict do nothing");
  expect(state.queries[1]!.params.slice(0, 5)).toEqual([null, 14, "artist", 11, 100]);

  expect(state.queries[2]!.sql).toContain('insert into "wikis"');
  expect(state.queries[2]!.params.slice(0, 5)).toEqual(["artist", 11, "Words", null, 1]);
});

test("catalogueSizes counts each table", async () => {
  state.rows = [[[1]], [[2]], [[3]], [[4]]];
  expect(await load((w) => w.catalogueSizes())).toEqual({ artists: 1, albums: 2, tracks: 3, tags: 4 });
  expect(state.queries.map((q) => q.sql)).toEqual([
    'select count(*) from "artists"',
    'select count(*) from "albums"',
    'select count(*) from "tracks"',
    'select count(*) from "tags"',
  ]);
});

test("addImage converts and saves, returning null on any failure", async () => {
  const data = Buffer.from("picture");

  expect(await load((w) => w.addImage(data, 100))).toBe("image-id");
  expect(state.converted).toEqual([data]);
  expect(state.saved[1]).toBeNull();
  expect(state.saved[2]).toBe(100);

  state.convertError = true;
  expect(await load((w) => w.addImage(data, 100))).toBeNull();

  state.convertError = false;
  state.saveError = true;
  expect(await load((w) => w.addImage(data, 100))).toBeNull();
});

test("setImage updates the right table and records catalogue pictures", async () => {
  await load(async (w) => {
    await w.setImage("users", 7, "user-image");
    await w.setImage("artists", 11, "artist-image");
    await w.setImage("albums", 12, "album-image");
  });

  expect(state.queries[0]!.sql).toContain('update "users"');
  expect(state.queries[0]!.params).toEqual(["user-image", 7]);
  expect(state.queries[1]!.sql).toContain('update "artists"');
  expect(state.queries[1]!.params).toEqual(["artist-image", 11]);
  expect(state.queries[2]!.sql).toContain('insert into "catalogue_images"');
  expect(state.queries[2]!.sql).toContain("on conflict do nothing");
  expect(state.queries[2]!.params.slice(0, 3)).toEqual(["artist", 11, "artist-image"]);
  expect(state.queries[3]!.sql).toContain('update "albums"');
  expect(state.queries[3]!.params).toEqual(["album-image", 12]);
  expect(state.queries[4]!.sql).toContain('insert into "catalogue_images"');
  expect(state.queries[4]!.params.slice(0, 3)).toEqual(["album", 12, "album-image"]);
  expect(state.queries).toHaveLength(5);
});

test("users are looked up, added and updated by id", async () => {
  state.rows = [[[7]]];
  expect(await load((w) => w.userId("member"))).toBe(7);
  state.rows = [];
  expect(await load((w) => w.userId("missing"))).toBeUndefined();

  state.rows = [[[8]]];
  expect(
    await load((w) =>
      w.addUser({
        username: "New",
        usernameNorm: "new",
        email: "new@imported.invalid",
        passwordHash: "hash",
        registeredAt: 100,
      })
    )
  ).toBe(8);

  await load(async (w) => {
    await w.setRegistered(8, 50);
    await w.setRealname(8, "Real Name");
  });

  expect(state.queries.at(-2)!.sql).toContain('update "users"');
  expect(state.queries.at(-2)!.params).toEqual([50, 8]);
  expect(state.queries.at(-1)!.params).toEqual(["Real Name", 8]);
});

test("scrobbles, loved tracks and follows report how many rows were added", async () => {
  state.rows = [[[1]], [[2]], [[3]]];
  expect(
    await load(async (w) => ({
      scrobble: await w.addScrobble(7, 13, 11, 12, 100),
      loved: await w.addLoved(7, 13, 100),
      follow: await w.addFollow(7, 8, 100),
    }))
  ).toEqual({ scrobble: 1, loved: 1, follow: 1 });

  expect(state.queries[0]!.sql).toContain('insert into "scrobbles"');
  expect(state.queries[0]!.sql).toContain("on conflict do nothing");
  expect(state.queries[0]!.params).toEqual([7, 13, 11, 12, 100, "import"]);
  expect(state.queries[1]!.params).toEqual([7, 13, 100]);
  expect(state.queries[2]!.params).toEqual([7, 8, 100]);

  state.rows = [[], [], []];
  expect(
    await load(async (w) => ({
      scrobble: await w.addScrobble(7, 13, 11, null, 100),
      loved: await w.addLoved(7, 13, 100),
      follow: await w.addFollow(7, 8, 100),
    }))
  ).toEqual({ scrobble: 0, loved: 0, follow: 0 });
});

test("playlists and obsessions skip rows that already exist", async () => {
  state.rows = [[[3]], [[4]], [], []];
  expect(
    await load(async (w) => ({
      playlist: await w.addPlaylist(7, "Mix", 100),
      obsession: await w.addObsession(7, 13, 100),
    }))
  ).toEqual({ playlist: false, obsession: false });

  state.rows = [[], [], [], []];
  expect(
    await load(async (w) => ({
      playlist: await w.addPlaylist(7, "Mix", 100),
      obsession: await w.addObsession(7, 13, 100),
    }))
  ).toEqual({ playlist: true, obsession: true });

  expect(state.queries[3]!.sql).toContain('insert into "playlists"');
  expect(state.queries[3]!.params).toEqual([7, "Mix", 100]);
  expect(state.queries[5]!.sql).toContain('insert into "obsessions"');
});

test("tag shouts are stored against the tag", async () => {
  await load((w) => w.addTagShout(8, 14, "Nice tag", 100));

  const [query] = state.queries;
  expect(query!.sql).toContain('insert into "shouts"');
  expect(query!.params.slice(0, 5)).toEqual([8, "tag", 14, "Nice tag", 100]);
});

test("events are created, described and given a lineup", async () => {
  state.rows = [[[21]]];
  expect(await load((w) => w.addEvent("Show", 1000, 100))).toBe(21);

  expect(state.queries[0]!.sql).toContain('insert into "events"');
  expect(state.queries[0]!.params.slice(0, 6)).toEqual(["Show", "", "", "", 1000, 100]);

  await load(async (w) => {
    await w.setEventText(21, "venue", "Hall", false);
    await w.setEventText(21, "description", "Words", true);
    await w.setEventStart(21, 2000);
    await w.addEventArtist(21, 11, 0);
    await w.addAttendance(21, 7, "going", 100);
  });

  const [venue, description, start, artist, attendance] = state.queries.slice(1);
  expect(venue!.sql).toContain('"events"."venue" =');
  expect(venue!.params).toEqual(["Hall", 21, ""]);
  expect(description!.sql).not.toContain("is null");
  expect(description!.params).toEqual(["Words", 21]);
  expect(start!.params).toEqual([2000, 21]);
  expect(artist!.sql).toContain('insert into "event_artists"');
  expect(artist!.sql).toContain("on conflict do nothing");
  expect(artist!.params.slice(0, 3)).toEqual([21, 11, 0]);
  expect(attendance!.sql).toContain('insert into "event_attendance"');
  expect(attendance!.params.slice(0, 4)).toEqual([21, 7, "going", 100]);
});

test("markImported upserts the marker", async () => {
  await load((w) => w.markImported('{"stats":1}'));

  const [query] = state.queries;
  expect(query!.sql).toContain('insert into "meta"');
  expect(query!.sql).toContain("on conflict");
  expect(query!.params).toEqual(["import", '{"stats":1}', '{"stats":1}']);
});
