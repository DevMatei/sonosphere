import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Tx } from "../db/client";

type Query = { sql: string; params: unknown[] };

const state = {
  responses: [] as unknown[],
  queries: [] as Query[],
  events: [] as string[],
  created: [] as unknown[][],
  updateMbid: true,
  updateMbidCalls: [] as unknown[][],
  offers: [] as unknown[][],
  offerResult: true,
};

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  return { rows: (state.responses.shift() ?? []) as never };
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
  transactRetry: async <T>(fn: (connection: Tx) => Promise<T>): Promise<T> => {
    state.events.push("retry-begin");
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
mock.module("../catalog/repo", () => ({
  withArtistEvidence: async (fn: (evidence: unknown) => Promise<unknown>) => fn({ source: "test" }),
  getOrCreateArtistTx: async (...args: unknown[]) => {
    state.created.push(args);
    return 11;
  },
  getOrCreateAlbumTx: async (...args: unknown[]) => {
    state.created.push(args);
    return 12;
  },
  getOrCreateTrackTx: async (...args: unknown[]) => {
    state.created.push(args);
    return 13;
  },
}));
mock.module("../catalog/artist-mbid", () => ({
  updateArtistMbid: async (...args: unknown[]) => {
    state.updateMbidCalls.push(args);
    return state.updateMbid;
  },
}));
mock.module("../images/gallery", () => ({
  offer: async (...args: unknown[]) => {
    state.offers.push(args);
    return state.offerResult;
  },
}));

const repo = await import("./repo");

beforeEach(() => {
  state.responses = [];
  state.queries = [];
  state.events = [];
  state.created = [];
  state.updateMbid = true;
  state.updateMbidCalls = [];
  state.offers = [];
  state.offerResult = true;
});

test("claim takes a row only when it was never looked up or is stale", async () => {
  state.responses = [[[5]]];

  expect(await repo.claim("album", 5, 100)).toBe(true);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('update "albums"');
  expect(query!.sql).toContain('set "meta_claimed_at"');
  expect(query!.sql).toContain('"albums"."id" =');
  expect(query!.sql).toContain('"albums"."meta_at" is null');
  expect(query!.sql).toContain('"albums"."meta_claimed_at" is null');
  expect(query!.sql).toContain("returning");
  expect(query!.params[1]).toBe(5);
  expect(query!.params[2]).toBe(100);
});

test("a finished lookup is fresh, and an unexplained failure is stale again within a day", async () => {
  await repo.looked("track", 3);
  await repo.lookupFailed("artist", 4, 30 * 86_400);

  const [done, failed] = state.queries;
  expect(done!.sql).toContain('set "meta_at" = $1, "meta_claimed_at" = $2');
  expect(done!.params.slice(1)).toEqual([null, 3]);
  expect(failed!.sql).toContain("GREATEST");
  const retryAt = failed!.params[0] as number;
  expect(Math.floor(Date.now() / 1000) - 30 * 86_400 + 86_400 - retryAt).toBeLessThanOrEqual(1);
});

test("claim reports a lost race when no row was updated", async () => {
  expect(await repo.claim("track", 5, 100)).toBe(false);
});

test("unclaim frees the lookup without marking it looked up", async () => {
  await repo.unclaim("artist", 7);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('update "artists"');
  expect(query!.sql).toContain('set "meta_claimed_at" =');
  expect(query!.sql).not.toContain('"meta_at"');
  expect(query!.params).toEqual([null, 7]);
});

test("addArtist creates through the catalogue transaction with evidence", async () => {
  expect(await repo.addArtist("Artist", "mbid-1")).toBe(11);

  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.created).toHaveLength(1);
  expect(state.created[0]!.slice(1)).toEqual(["Artist", "mbid-1", { source: "test" }]);
});

test("addAlbum and addTrack create through the catalogue transaction", async () => {
  expect(await repo.addAlbum(7, "Album", "2001-01-01")).toBe(12);
  expect(await repo.addTrack(7, "Song", 210)).toBe(13);

  expect(state.events).toEqual(["begin", "commit", "begin", "commit"]);
  expect(state.created[0]!.slice(1)).toEqual([7, "Album", "2001-01-01"]);
  expect(state.created[1]!.slice(1)).toEqual([7, "Song", 210]);
});

test("setArtist reports a claimed MusicBrainz id", async () => {
  expect(await repo.setArtist(7, { mbid: "mbid-1", spotifyId: "sp-1" })).toBe(true);

  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.updateMbidCalls).toHaveLength(1);
  expect(state.updateMbidCalls[0]!.slice(1)).toEqual([7, { mbid: "mbid-1", spotifyId: "sp-1" }]);
  expect(state.queries).toHaveLength(0);
});

test("setArtist still writes the other fields when the MusicBrainz id was taken", async () => {
  state.updateMbid = false;

  expect(await repo.setArtist(7, { mbid: "taken", spotifyId: "sp-1" })).toBe(false);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('update "artists"');
  expect(query!.params).toEqual(["sp-1", 7]);
});

test("setArtist writes only what is left when a taken id has no other fields", async () => {
  state.updateMbid = false;

  expect(await repo.setArtist(7, { mbid: "taken" })).toBe(false);
  expect(state.queries).toHaveLength(0);
});

test("setArtist writes fields without a MusicBrainz id", async () => {
  expect(await repo.setArtist(7, { wdAt: 100 })).toBe(true);

  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.params).toEqual([100, 7]);
});

test("setArtist with nothing to write does not touch the database", async () => {
  expect(await repo.setArtist(7, {})).toBe(true);
  expect(state.queries).toHaveLength(0);
});

test("setAlbum clears the release type when the MusicBrainz id changes", async () => {
  await repo.setAlbum(9, { mbid: "mbid-9", releaseDate: "2002-02-02" });

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('update "albums"');
  expect(query!.sql).toContain('"release_type"');
  expect(query!.params).toContain("mbid-9");
  expect(query!.params).toContain("2002-02-02");
  expect(query!.params).toContain(null);
});

test("setAlbum keeps the release type for an unrelated change", async () => {
  await repo.setAlbum(9, { coverAt: 50 });

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).not.toContain('"release_type"');
  expect(query!.params).toEqual([50, 9]);
});

test("setAlbum with nothing to write does not touch the database", async () => {
  await repo.setAlbum(9, {});
  expect(state.queries).toHaveLength(0);
});

test("setTrack writes the given fields", async () => {
  await repo.setTrack(3, { duration: 200, metaAt: 10 });

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('update "tracks"');
  expect(query!.params).toEqual([200, 10, 3]);
});

test("setTrack with nothing to write does not touch the database", async () => {
  await repo.setTrack(3, {});
  expect(state.queries).toHaveLength(0);
});

test("attachTrack does nothing when the album is missing", async () => {
  await repo.attachTrack(3, 9);

  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.queries).toHaveLength(1);
});

test("attachTrack does nothing when the album track list is locked", async () => {
  state.responses = [[[true]]];

  await repo.attachTrack(3, 9);

  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.sql).toContain("for no key update");
});

test("attachTrack files an unplaced track on the album", async () => {
  state.responses = [[[false]]];

  await repo.attachTrack(3, 9);

  expect(state.queries).toHaveLength(2);
  const update = state.queries[1]!;
  expect(update.sql).toContain('update "tracks"');
  expect(update.sql).toContain('"album_id"');
  expect(update.sql).toContain('"tracks"."album_id" is null');
  expect(update.params).toEqual([9, 3]);
});

test("row getters ask for one row or the requested ids", async () => {
  state.responses = [[[7]]];

  expect((await repo.artistRow(7))?.id).toBe(7);

  expect(state.queries[0]!.sql).toContain("select");
  expect(state.queries[0]!.sql).toContain('from "artists"');
  expect(state.queries[0]!.params).toEqual([7, 1]);

  expect(await repo.albumRows([])).toEqual([]);
  expect(await repo.trackRows([])).toEqual([]);
  expect(state.queries).toHaveLength(1);

  state.responses = [[[1]], [[2]]];
  expect((await repo.albumRows([1, 2])).map((r) => r.id)).toEqual([1]);
  expect((await repo.trackRows([1, 2])).map((r) => r.id)).toEqual([2]);
  expect(state.queries).toHaveLength(3);
  expect(state.queries[1]!.params).toEqual([1, 2]);
});

test("albumByMbid scopes the lookup to the artist", async () => {
  state.responses = [[[9]]];

  expect((await repo.albumByMbid(7, "mbid-9"))?.id).toBe(9);

  expect(state.queries[0]!.sql).toContain('"albums"."artist_id" =');
  expect(state.queries[0]!.sql).toContain('"albums"."mbid" =');
  expect(state.queries[0]!.params).toEqual([7, "mbid-9", 1]);
});

test("trackAlbumCover joins the track to its album", async () => {
  state.responses = [[[null]]];

  expect(await repo.trackAlbumCover(3)).toEqual({ imageId: null });

  const [query] = state.queries;
  expect(query!.sql).toContain('from "tracks"');
  expect(query!.sql).toContain('left join "albums"');
  expect(query!.params).toEqual([3, 1]);
});

test("borrowBaseCover skips an album that already has a picture", async () => {
  state.responses = [[[9, 7, "Believe", "believe (deluxe edition)", null, "picture"]]];

  expect(await repo.borrowBaseCover(9)).toBe(false);
  expect(state.queries).toHaveLength(1);
});

test("borrowBaseCover skips a title without an edition suffix", async () => {
  state.responses = [[[9, 7, "Believe", "believe", null, null]]];

  expect(await repo.borrowBaseCover(9)).toBe(false);
  expect(state.queries).toHaveLength(1);
});

test("borrowBaseCover finds the base edition's picture", async () => {
  state.responses = [[[9, 7, "Believe", "believe (deluxe edition)", null, null]], [[42]]];

  expect(await repo.borrowBaseCover(9)).toBe(true);

  expect(state.queries).toHaveLength(2);
  const query = state.queries[1]!;
  expect(query.sql).toContain('"albums"."title_norm" =');
  expect(query.sql).toContain('"albums"."image_id" is not null');
  expect(query.params).toEqual([7, "believe", 1]);
  expect(state.offers).toEqual([["album", 9, 42]]);
});

test("borrowBaseCover reports no base picture", async () => {
  state.responses = [[[9, 7, "Believe", "believe (deluxe edition)", null, null]], []];

  expect(await repo.borrowBaseCover(9)).toBe(false);
  expect(state.offers).toHaveLength(0);
});

test("setTrackList leaves a locked album alone", async () => {
  state.responses = [[[true]]];

  await repo.setTrackList(9, 7, [{ title: "Song", seconds: 200 }]);

  expect(state.queries).toHaveLength(1);
  expect(state.events).toEqual(["retry-begin", "commit"]);
});

test("setTrackList keeps existing tracks and files new ones at their positions", async () => {
  state.responses = [[[false]], [[1, "Known", false, 1]], [[2, "new", 0, null]], [], [], []];

  await repo.setTrackList(9, 7, [
    { title: "Known", seconds: 100 },
    { title: "New", seconds: 200 },
    { title: "New", seconds: 0 },
  ]);

  expect(state.events).toEqual(["retry-begin", "commit"]);
  expect(state.queries).toHaveLength(7);
  expect(state.queries[3]!.sql.toLowerCase()).toContain('update "tracks"');
  expect(state.queries[3]!.sql).toContain("unnest(");
  expect(state.queries[4]!.sql.toLowerCase()).toContain('update "tracks"');
  expect(state.queries[4]!.sql).toContain('"tracks"."album_id" is null');
  const positions = state.queries[6]!;
  expect(positions.sql).toContain('insert into "album_tracks"');
  expect(positions.params).toEqual([9, 2, 2]);
});

test("setTrackList deletes an unplayed duplicate and renumbers the rest", async () => {
  state.responses = [
    [[false]],
    [
      [1, "Same", false, 2],
      [2, "Same", false, 3],
    ],
    [],
    [],
  ];

  await repo.setTrackList(9, 7, [{ title: "Same", seconds: 100 }]);

  expect(state.queries).toHaveLength(5);
  const deletion = state.queries[2]!;
  expect(deletion.sql).toContain('delete from "album_tracks"');
  expect(deletion.params).toEqual([9, 2]);
  const rest = state.queries[3]!;
  expect(rest.sql).toContain("not in");
  expect(rest.params).toEqual([9, 1]);
  expect(state.queries[4]!.params).toEqual([9, 1, 1]);
});

test("setTrackList creates a missing track with its duration and attaches it", async () => {
  state.responses = [[[false]], [], [], [], [[8, "new", 0, null]], [], [], []];

  await repo.setTrackList(9, 7, [{ title: "New", seconds: 200 }]);

  expect(state.queries).toHaveLength(9);
  const insert = state.queries[3]!;
  expect(insert.sql).toContain('insert into "tracks"');
  expect(insert.params.slice(0, 5)).toEqual([7, "New", "new", 200, 9]);
  expect(state.queries[4]!.sql).toContain("select");
  expect(state.queries[5]!.sql).toContain("unnest(");
  expect(state.queries[6]!.sql.toLowerCase()).toContain('"tracks"."album_id" is null');
  expect(state.queries[8]!.params).toEqual([9, 8, 1]);
});

test("setTrackList zeroes an impossible duration", async () => {
  state.responses = [[[false]], [], [], [], [[8, "new", 0, null]], [], [], []];

  await repo.setTrackList(9, 7, [{ title: "New", seconds: 90_000 }]);

  expect(state.queries[3]!.params[3]).toBe(0);
});

test("setTrackList skips the upsert when the order is unchanged", async () => {
  state.responses = [[[false]], [[1, "Old", true, 1]], [[1]]];

  await repo.setTrackList(9, 7, []);

  expect(state.queries).toHaveLength(3);
  const rest = state.queries[2]!;
  expect(rest.sql).not.toContain("not in");
});

test("addDiscography inserts missing albums and attaches MusicBrainz ids", async () => {
  state.responses = [[], [], [], [[10, "album", null, null]], []];

  expect(await repo.addDiscography(7, [{ mbid: "mbid-1", title: "Album", date: "2001-01-01" }])).toBe(1);

  expect(state.queries).toHaveLength(5);
  expect(state.queries[2]!.sql).toContain('insert into "albums"');
  expect(state.queries[2]!.params.slice(0, 4)).toEqual([7, "Album", "album", "2001-01-01"]);
  expect(state.queries[4]!.sql.toLowerCase()).toContain('update "albums"');
  expect(state.queries[4]!.params.slice(0, 3)).toEqual([[10], ["mbid-1"], ["2001-01-01"]]);
});

test("addDiscography skips an album whose MusicBrainz id is known", async () => {
  state.responses = [[[10, "album", "mbid-1", null]], []];

  expect(await repo.addDiscography(7, [{ mbid: "mbid-1", title: "Album", date: "2001-01-01" }])).toBe(0);

  expect(state.queries).toHaveLength(2);
  expect(state.queries[1]!.sql).toContain('from "album_folds"');
});

test("addDiscography attaches an id to an album with the same normalized title", async () => {
  state.responses = [[[10, "album", null, null]], [], []];

  expect(await repo.addDiscography(7, [{ mbid: "mbid-1", title: "Album", date: null }])).toBe(1);

  expect(state.queries).toHaveLength(3);
  expect(state.queries[2]!.params.slice(0, 3)).toEqual([[10], ["mbid-1"], [null]]);
});

test("addDiscography resolves a folded title to its album", async () => {
  state.responses = [[], [["album", 20]], [[20, "other", null, null]], []];

  expect(await repo.addDiscography(7, [{ mbid: "mbid-1", title: "Album", date: "2001-01-01" }])).toBe(1);

  expect(state.queries).toHaveLength(4);
  expect(state.queries[2]!.sql).toContain('"albums"."id" in');
  expect(state.queries[2]!.params).toEqual([20]);
  expect(state.queries[3]!.params.slice(0, 3)).toEqual([[20], ["mbid-1"], ["2001-01-01"]]);
});

test("addDiscography deduplicates titles and leaves an album that already has an id", async () => {
  state.responses = [[[10, "album", null, null]], []];

  expect(
    await repo.addDiscography(7, [
      { mbid: "mbid-1", title: "Album", date: "2001-01-01" },
      { mbid: "mbid-2", title: "Album", date: "2002-02-02" },
    ])
  ).toBe(1);

  expect(state.queries).toHaveLength(3);
  expect(state.queries[2]!.params.slice(0, 3)).toEqual([[10], ["mbid-1"], ["2001-01-01"]]);
});

test("coverless selects albums with an id but no cover or cover search", async () => {
  state.responses = [[[1, "mbid", "Album", "album", 7, null, null]]];

  expect(await repo.coverless(5)).toEqual([
    { id: 1, mbid: "mbid", title: "Album", titleNorm: "album", artistId: 7, spAt: null, lfAt: null },
  ]);

  const [query] = state.queries;
  expect(query!.sql).toContain('"albums"."mbid" is not null');
  expect(query!.sql).toContain('"albums"."image_id" is null');
  expect(query!.sql).toContain('"albums"."cover_at" is null');
  expect(query!.params).toEqual([5]);
});

test("artistNames skips the query without ids and maps the rest", async () => {
  expect(await repo.artistNames([])).toEqual(new Map());

  state.responses = [
    [
      [7, "Artist"],
      [8, "Other"],
    ],
  ];
  expect(await repo.artistNames([7, 8])).toEqual(
    new Map([
      [7, "Artist"],
      [8, "Other"],
    ])
  );
  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.params).toEqual([7, 8]);
});

test("answered markers write the timestamp", async () => {
  await repo.spotifyAnswered("album", 9);
  await repo.lastfmAnswered("track", 3);

  expect(state.queries).toHaveLength(2);
  expect(state.queries[0]!.sql).toContain('update "albums"');
  expect(state.queries[0]!.params[1]).toBe(9);
  expect(state.queries[1]!.sql).toContain('update "tracks"');
  expect(state.queries[1]!.params[1]).toBe(3);
});

test("wikidataAnswered skips an empty list", async () => {
  await repo.wikidataAnswered([]);
  expect(state.queries).toHaveLength(0);

  await repo.wikidataAnswered([3, 4]);
  expect(state.queries[0]!.sql).toContain('update "artists"');
  expect(state.queries[0]!.params[1]).toBe(3);
  expect(state.queries[0]!.params[2]).toBe(4);
});

test("catalogueCopyPicture prefers the Spotify id and falls back to the name", async () => {
  state.responses = [[["url", 300, 300]]];

  expect(await repo.catalogueCopyPicture("sp-1", "Artist")).toEqual({ url: "url", width: 300, height: 300 });
  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.params).toEqual(["sp-1"]);

  state.responses = [[], [["fallback", 100, 100]]];
  expect(await repo.catalogueCopyPicture("sp-2", "Artist")).toEqual({
    url: "fallback",
    width: 100,
    height: 100,
  });
  expect(state.queries).toHaveLength(3);
  expect(state.queries[2]!.sql).toContain('"spotify_artist_pics"."name_norm" =');
  expect(state.queries[2]!.params).toEqual(["artist", 1]);
});

test("due queries filter and order the rows they hand back", async () => {
  state.responses = [
    [[1, "mbid"]],
    [[2, "name", "sp"]],
    [[3, "name", "disambig", "sp", "mbid", null]],
    [[4, 7, "Album", "album"]],
    [[5, 7]],
    [[6, 7, "Album", "album"]],
    [[7, 7]],
  ];

  expect(await repo.wikidataDueArtists(50, 100)).toEqual([{ id: 1, mbid: "mbid" }]);
  expect(await repo.picturelessArtists(10, 20)).toEqual([{ id: 2, name: "name", spotifyId: "sp" }]);
  expect(await repo.spotifyDueArtists(10)).toEqual([
    { id: 3, name: "name", disambig: "disambig", spotifyId: "sp", mbid: "mbid", spAt: null },
  ]);
  expect(await repo.spotifyDueAlbums(10)).toEqual([{ id: 4, artistId: 7, title: "Album", titleNorm: "album" }]);
  expect(await repo.spotifyDueTracks(10)).toEqual([{ id: 5, artistId: 7 }]);
  expect(await repo.lastfmDueAlbums(10)).toEqual([{ id: 6, artistId: 7, title: "Album", titleNorm: "album" }]);
  expect(await repo.lastfmDueTracks(10)).toEqual([{ id: 7, artistId: 7 }]);
  expect(state.queries.map((q) => q.params)).toEqual([[100, 50], [10, 20], [10], [10], [10], [10], [10]]);
  expect(state.queries[2]!.sql).toContain('"artists"."sp_at" is null');
  expect(state.queries[4]!.sql).toContain('"tracks"."duration" = 0');
});

test("unlookedBatch runs the batched three-kind query", async () => {
  state.responses = [[{ kind: "album", id: 4, artist: "Artist" }]];

  expect([...(await repo.unlookedBatch(1, 2, 3))]).toEqual([{ kind: "album", id: 4, artist: "Artist" }]);

  const [query] = state.queries;
  expect(query!.sql).toContain("with batch");
  expect(query!.sql).toContain("union all");
  expect(query!.sql).toContain('"meta_claimed_at" is null');
  expect(query!.params).toEqual([expect.any(Number), 1, expect.any(Number), 2, expect.any(Number), 3]);
});

test("untypedAlbums selects albums with an id but no release type", async () => {
  state.responses = [[[4, "mbid"]]];

  expect(await repo.untypedAlbums(500)).toEqual([{ id: 4, mbid: "mbid" }]);

  const [query] = state.queries;
  expect(query!.sql).toContain('"albums"."mbid" is not null');
  expect(query!.sql).toContain('"albums"."release_type" is null');
  expect(query!.params).toEqual([500]);
});

test("setReleaseTypes skips an empty map and updates the rest", async () => {
  await repo.setReleaseTypes(new Map());
  expect(state.queries).toHaveLength(0);

  await repo.setReleaseTypes(
    new Map([
      [1, "album"],
      [2, "single"],
    ])
  );

  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.sql).toContain("unnest(");
  expect(state.queries[0]!.params).toEqual([
    [1, 2],
    ["album", "single"],
  ]);
});

test("singlesOnAlbums returns the raw pairs in order", async () => {
  state.responses = [[{ single: 4, album: 9 }]];

  expect(await repo.singlesOnAlbums(3, 20)).toEqual([{ single: 4, album: 9 }]);

  const [query] = state.queries;
  expect(query!.sql).toContain("release_type = 'single'");
  expect(query!.sql.toLowerCase()).toContain("left join lateral");
  expect(query!.params).toEqual([3, 20]);
});
