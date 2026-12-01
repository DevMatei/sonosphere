import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import { sql } from "drizzle-orm";
import type { Tx } from "../db/client";
import { like } from "../util";

type Query = { sql: string; params: unknown[] };
const AT = 1_700_000_000;

const state = {
  rows: [] as unknown[][],
  handler: null as ((query: string, params: unknown[]) => unknown[][] | undefined) | null,
  queries: [] as Query[],
  events: [] as string[],
  calls: [] as unknown[][],
  audits: [] as unknown[][],
  pairs: sql`pair`,
};

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  const custom = state.handler?.(query, params);
  return { rows: custom ?? state.rows };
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
mock.module("../catalog/repo", () => ({
  getOrCreateTracksTx: async (...args: unknown[]) => {
    state.calls.push(["getOrCreateTracks", ...args]);
    return [2];
  },
}));
mock.module("../catalog/moves", () => ({
  movePairs: (...args: unknown[]) => {
    state.calls.push(["movePairs", ...args]);
    return state.pairs;
  },
  moveRefsTx: async (...args: unknown[]) => {
    state.calls.push(["moveRefs", ...args]);
  },
}));
mock.module("../images/gallery", () => ({
  moveEntriesTx: async (...args: unknown[]) => {
    state.calls.push(["moveEntries", ...args]);
  },
  syncAlbumMainsTx: async (...args: unknown[]) => {
    state.calls.push(["syncAlbumMains", ...args]);
  },
  syncMainTx: async (...args: unknown[]) => {
    state.calls.push(["syncMain", ...args]);
  },
}));
mock.module("../http", () => ({
  bad: (key: string) => {
    throw Object.assign(new Error(key), { key });
  },
  missing: (key: string) => {
    throw Object.assign(new Error(key), { key });
  },
}));
mock.module("../util", () => ({ like, now: () => AT }));
mock.module("../site/audit", () => ({
  auditTx: async (...args: unknown[]) => {
    state.audits.push(args);
  },
}));

const repo = await import("./catalogue.repo");

const actor = { id: 1, username: "admin" };
const album = { id: 4, label: "Record", artist: "Artist", artistId: 3 };
const track = { id: 5, label: "Song", artist: "Artist", artistId: 3 };

beforeEach(() => {
  state.rows = [];
  state.handler = null;
  state.queries = [];
  state.events = [];
  state.calls = [];
  state.audits = [];
  state.pairs = sql`pair`;
});

test("catRow loads an artist, album or track with its display label", async () => {
  state.rows = [[3, "Artist"]];
  expect(await repo.catRow("artist", 3)).toEqual({ id: 3, label: "Artist", artist: null, artistId: null });
  expect(state.queries[0]!.sql).toContain('from "artists"');

  state.rows = [[4, "Record", "Artist", 3]];
  expect(await repo.catRow("album", 4)).toEqual(album);
  expect(state.queries[1]!.sql).toContain('inner join "artists"');

  state.rows = [[5, "Song", "Artist", 3]];
  expect(await repo.catRow("track", 5)).toEqual(track);

  state.rows = [];
  expect(await repo.catRow("track", 99)).toBeNull();
});

test("catRows returns a map keyed by id and skips the query for no ids", async () => {
  expect(await repo.catRows("artist", [])).toEqual(new Map());

  state.rows = [
    [3, "Artist"],
    [7, "Other"],
  ];
  const artists = await repo.catRows("artist", [3, 7]);
  expect(artists.get(3)).toEqual({ id: 3, label: "Artist", artist: null, artistId: null });
  expect(artists.get(7)?.label).toBe("Other");

  state.rows = [[4, "Record", "Artist", 3]];
  expect((await repo.catRows("album", [4])).get(4)).toEqual(album);
});

test("describe shows the artist for releases but not for artists", () => {
  expect(repo.describe({ id: 3, label: "Artist", artist: null, artistId: null })).toBe("Artist");
  expect(repo.describe(album)).toBe("Record by Artist");
});

test("artist search returns counts, scrobbles and the full result total", async () => {
  state.rows = [[3, "Artist", null, 100, 2, 1, 50, "12"]];

  expect(await repo.search("artist", "%art%", { limit: 10, offset: 0 })).toEqual({
    items: [{ id: 3, name: "Artist", artist: null, createdAt: 100, tracks: 2, albums: 1, scrobbles: 50 }],
    total: 12,
  });
  const query = state.queries[0]!;
  expect(query.sql).toContain('order by "search_items"."name_norm", "search_items"."id"');
  expect(query.sql).toContain('"artists"."name_norm" LIKE');
  expect(query.params).toEqual(["%art%", 10]);
});

test.each(["album", "track"] as const)("%s search shares one deduplicated title-or-artist match set", async (kind) => {
  await repo.search(kind, "%a%", { limit: 5, offset: 5 });
  expect(state.queries).toHaveLength(1);
  const query = state.queries[0]!;
  const table = kind === "album" ? "albums" : "tracks";
  expect(query.sql).toContain(`"${table}"."title_norm" LIKE`);
  expect(query.sql).toContain('"artists"."name_norm" LIKE');
  expect(query.sql.match(/\bunion\b/gi)).toHaveLength(1);
  expect(query.sql).not.toContain("union all");
  expect(query.sql).toContain('inner join "matching_ids"');
  expect(query.sql).toContain('count(*) as "total" from "matching_ids"');
  expect(query.sql).toContain(`order by "${table}"."title_norm", "${table}"."id"`);
  expect(query.sql).toContain('order by "search_items"."title_norm", "search_items"."id"');
  expect(query.params).toEqual(["%a%", "%a%", 5, 5]);
});

test("search returns the total even when the requested page is empty", async () => {
  state.rows = [[null, null, null, null, null, null, null, "7"]];
  expect(await repo.search("album", "%a%", { limit: 5, offset: 10 })).toEqual({ items: [], total: 7 });

  state.rows = [[null, null, null, null, null, null, null, "0"]];
  expect(await repo.search("track", "%none%", { limit: 5, offset: 0 })).toEqual({ items: [], total: 0 });
});

test("artistNames and artistsWithCounts use the artist table", async () => {
  state.rows = [
    [3, "Artist"],
    [4, "Other"],
  ];
  expect(await repo.artistNames(2, 10)).toEqual([
    { id: 3, name: "Artist" },
    { id: 4, name: "Other" },
  ]);
  expect(state.queries[0]!.sql).toContain('order by "artists"."id"');
  expect(state.queries[0]!.params).toEqual([2, 10]);

  state.rows = [[3, "Artist", 50, 2, 1]];
  expect(await repo.artistsWithCounts([3])).toEqual([{ id: 3, name: "Artist", scrobbles: 50, tracks: 2, albums: 1 }]);
  expect(state.queries[1]!.params).toEqual([3, 3, 3, 3]);
});

test("duplicate artist search bounds IDs before fetching counts and keeps ranked order", async () => {
  state.handler = (query) =>
    query.includes("limit")
      ? [[2], [1]]
      : [
          [1, "The Beatles", 20, 2, 1],
          [2, "Beatles", 10, 1, 0],
        ];
  expect((await repo.searchDuplicateArtists("beat_les", 25)).map(({ id }) => id)).toEqual([2, 1]);
  expect(state.queries[0]!.sql).toContain('"name_norm" LIKE');
  expect(state.queries[0]!.params).toEqual(["%beat\\_les%", "beat_les", 25]);
  expect(state.queries[1]!.params).toEqual([2, 1, 2, 1, 2, 1, 2, 1]);
});

test("short duplicate artist searches use a prefix or exact name instead of a short contains pattern", async () => {
  expect(await repo.searchDuplicateArtists("u2", 25)).toEqual([]);
  expect(state.queries[0]!.params).toEqual(["u2%", "u2", 25]);
  expect(await repo.searchDuplicateArtists("!!!", 25)).toEqual([]);
  expect(state.queries[1]!.params).toEqual(["!!!", "!!!", 25]);
});

test("artistMove reports the target of a previous merge", async () => {
  state.rows = [[7]];
  expect(await repo.artistMove(3)).toBe(7);
  expect(state.queries[0]!.params).toEqual(["artist", 3]);

  state.rows = [];
  expect(await repo.artistMove(99)).toBeNull();
});

test("artistMergeState returns entries and previous moves for the ids", async () => {
  state.rows = [[3, "Artist"]];
  state.handler = (query) => (query.includes("catalogue_moves") ? [[5, 3]] : [[3, "Artist"]]);

  expect(await repo.artistMergeState([3, 4])).toEqual({
    entries: [{ id: 3, name: "Artist" }],
    moves: [{ source: 5, target: 3 }],
  });
});

test("tracklist is ordered by album position", async () => {
  state.rows = [
    [1, "One", "Artist"],
    [2, "Two", "Artist"],
  ];

  expect(await repo.tracklist(4)).toEqual([
    { id: 1, name: "One", artist: "Artist" },
    { id: 2, name: "Two", artist: "Artist" },
  ]);
  expect(state.queries[0]!.sql).toContain('"album_tracks"."position"');
  expect(state.queries[0]!.params).toEqual([4]);
});

test("details reads only the fields each kind supports", async () => {
  state.rows = [["mbid-a", "spotify-a"]];
  expect(await repo.details("artist", 3)).toEqual({ mbid: "mbid-a", spotifyId: "spotify-a" });

  state.rows = [["2020", "album", "mbid-a"]];
  expect(await repo.details("album", 4)).toEqual({ releaseDate: "2020", releaseType: "album", mbid: "mbid-a" });

  state.rows = [[200]];
  expect(await repo.details("track", 5)).toEqual({ duration: 200 });

  state.rows = [];
  expect(await repo.details("artist", 99)).toEqual({});
});

test("setDetails updates the matching table and audits in a transaction", async () => {
  const entry = { action: "catalogue.edit", targetId: 3 };

  await repo.setDetails("artist", 3, { mbid: "a" }, actor, entry);
  await repo.setDetails("album", 4, { releaseType: "ep" }, actor, entry);
  await repo.setDetails("track", 5, { duration: 200 }, actor, entry);

  expect(state.events).toEqual(["begin", "commit", "begin", "commit", "begin", "commit"]);
  const updates = state.queries.filter((query) => query.sql.startsWith("update"));
  expect(updates.map((query) => query.sql.split(" ")[1])).toEqual(['"artists"', '"albums"', '"tracks"']);
  expect(updates[0]!.params).toEqual(["a", 3]);
  expect(state.audits).toHaveLength(3);
});

test("auditEntry parses stored JSON and returns null when missing", async () => {
  state.rows = [[7, "catalogue.rename", "artist", 3, '{"from":"Old","to":"New"}']];

  expect(await repo.auditEntry(7)).toEqual({
    id: 7,
    action: "catalogue.rename",
    targetType: "artist",
    targetId: 3,
    data: { from: "Old", to: "New" },
  });

  state.rows = [];
  expect(await repo.auditEntry(99)).toBeNull();
});

test("existingTracks counts distinct existing ids without a query for none", async () => {
  expect(await repo.existingTracks([])).toBe(0);

  state.rows = [[2]];
  expect(await repo.existingTracks([1, 2, 3])).toBe(2);
  expect(state.queries[0]!.sql).toContain("in (");
  expect(state.queries[0]!.params).toContain(1);
});

test("setting a tracklist creates new titles, links tracks and locks the album", async () => {
  state.rows = [[1, "One", "Artist"]];

  await repo.setTracklist(album, [1, "New Song"], actor, (ids) => ({ action: "catalogue.tracklist", ids }));

  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.calls).toContainEqual(["getOrCreateTracks", tx, [{ artistId: 3, title: "New Song" }]]);
  expect(state.queries.some((query) => query.sql.startsWith('delete from "album_tracks"'))).toBe(true);
  expect(state.queries.some((query) => query.sql.startsWith('insert into "album_tracks"'))).toBe(true);
  expect(state.queries.some((query) => query.sql.includes('"tracklist_locked" ='))).toBe(true);
  expect(state.audits[0]![2]).toEqual({ action: "catalogue.tracklist", ids: [1, 2] });
});

test("a tracklist that lists a track twice is refused before writing", async () => {
  await expect(
    repo.setTracklist(album, [1, 1], actor, () => ({ action: "catalogue.tracklist" }))
  ).rejects.toMatchObject({ key: "trackListedTwice" });

  expect(state.events).toEqual(["begin", "rollback"]);
  expect(state.queries.some((query) => query.sql.startsWith('delete from "album_tracks"'))).toBe(false);
  expect(state.audits).toEqual([]);
});

test("merging albums moves references and records the move", async () => {
  state.handler = (query) => (query.includes('from "albums"') && query.includes("for update") ? [[1], [2]] : []);

  const result = await repo.merge("album", 1, 2, actor, (detail) => ({ action: "catalogue.merge", detail }));

  expect(result).toEqual({ detail: {}, artists: [] });
  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.calls.some((call) => call[0] === "moveEntries")).toBe(true);
  expect(state.calls.some((call) => call[0] === "moveRefs")).toBe(true);
  expect(state.calls.some((call) => call[0] === "syncAlbumMains")).toBe(true);
  expect(state.queries.some((query) => query.sql.includes('DELETE FROM "albums"'))).toBe(true);
  expect(state.queries.some((query) => query.sql.includes('INSERT INTO "catalogue_moves"'))).toBe(true);
  expect(state.audits[0]![2]).toEqual({ action: "catalogue.merge", detail: {} });
});

test("merging a missing album still audits without deleting anything", async () => {
  state.handler = (query) => (query.includes('from "albums"') && query.includes("for update") ? [[1]] : []);

  const result = await repo.merge("album", 1, 2, actor, () => ({ action: "catalogue.merge" }));

  expect(result).toEqual({ detail: {}, artists: [] });
  expect(state.queries.some((query) => query.sql.startsWith('delete from "albums"'))).toBe(false);
  expect(state.audits).toHaveLength(1);
});

test("merging an artist with no source row is a no-op", async () => {
  expect(await repo.mergeArtistTx(tx as unknown as Tx, 1, 2)).toEqual({ merged: 0, moved: 0 });
});

test("artist merges lock source children and matching destination titles in order", async () => {
  state.handler = (query) => {
    if (query.includes('from "artists"') && query.endsWith("for update")) {
      return [
        [1, "Source", "source", "", null, AT, 0, 0, 0, null, null, null, null, null],
        [2, "Target", "target", "", null, AT, 0, 0, 0, null, null, null, null, null],
      ];
    }
    if (query.includes('"dst_tracks"'))
      return [
        [3, 5],
        [4, null],
      ];
    if (query.includes('"dst_albums"'))
      return [
        [6, null],
        [7, 8],
      ];
    return [];
  };

  const result = await repo.merge("artist", 1, 2, actor, (detail) => ({ action: "catalogue.merge", detail }));

  expect(result.detail).toEqual({ merged: 2, moved: 2 });
  expect(state.events).toEqual(["begin", "commit"]);
  const locks = state.queries.filter(({ sql }) => sql.endsWith("for update"));
  expect(locks).toHaveLength(3);
  for (const [index, table] of ["albums", "tracks"].entries()) {
    const lock = locks[index + 1]!;
    expect(lock.sql).toContain(
      `from "${table}" where ("${table}"."artist_id" = $1 or ("${table}"."artist_id" = $2 and "${table}"."title_norm" in (select "title_norm" from "${table}" where "${table}"."artist_id" = $3)))`
    );
    expect(lock.sql.endsWith(`order by "${table}"."id" for update`)).toBe(true);
    expect(lock.params).toEqual([1, 2, 1]);
  }
  expect(state.calls).toContainEqual(["movePairs", [{ source: 3, target: 5 }]]);
  expect(state.calls).toContainEqual(["movePairs", [{ source: 7, target: 8 }]]);
});

test("artist merge moves history in bounded batches after the metadata transaction, then deletes the source", async () => {
  let batches = 2;
  state.handler = (query) => {
    if (query.includes('from "artists"') && query.includes("for update")) return [[1], [2]];
    if (query.includes("WITH batch AS")) return batches-- > 0 ? [[9]] : [];
    return [];
  };

  const result = await repo.merge("artist", 1, 2, actor, (detail) => ({ action: "catalogue.merge", detail }));

  expect(result).toEqual({ detail: { merged: 0, moved: 0 }, artists: [2] });
  expect(state.events).toEqual(["begin", "commit"]);
  const metadata = state.queries.findIndex(({ sql }) => sql.includes('INSERT INTO "catalogue_moves"'));
  const batchesAt = state.queries.flatMap(({ sql }, i) => (sql.includes("WITH batch AS") ? [i] : []));
  const deletion = state.queries.findIndex(({ sql }) => sql.startsWith('delete from "artists"'));
  expect(metadata).toBeGreaterThan(-1);
  expect(batchesAt).toHaveLength(3);
  expect(state.queries[batchesAt[0]!]!.params).toEqual([1, 2000, 2]);
  expect(batchesAt[0]).toBeGreaterThan(metadata);
  expect(deletion).toBeGreaterThan(batchesAt.at(-1)!);
});

test("nameClash looks across artists but within one artist's releases", async () => {
  state.rows = [[7]];
  expect(await repo.nameClash("artist", { id: 3, label: "A", artist: null, artistId: null }, "b")).toBe(7);
  expect(state.queries[0]!.sql).toContain('"artists"."name_norm" =');
  expect(state.queries[0]!.params).toContain(3);

  state.rows = [[8]];
  expect(await repo.nameClash("album", album, "b")).toBe(8);
  expect(state.queries[1]!.sql).toContain('"albums"."artist_id" =');

  state.rows = [];
  expect(await repo.nameClash("track", track, "b")).toBeNull();
});

test("rename updates the title and normalised name on each table", async () => {
  await repo.rename("artist", 3, "New", "new");
  expect(state.queries[0]!.sql).toContain('update "artists"');
  expect(state.queries[0]!.params).toEqual(["New", "new", 3]);

  state.handler = (query) => (query.startsWith("select") ? [[3]] : [[4]]);
  await repo.rename("album", 4, "New", "new");
  expect(state.queries[2]!.sql).toContain('from "artists" where "artists"."id" = $1 for key share');
  expect(state.queries[3]!.sql).toContain('update "albums"');
  expect(state.queries[3]!.params).toEqual(["New", "new", 4, 3]);

  await repo.rename("track", 5, "New", "new");
  expect(state.queries[5]!.sql).toContain('from "artists" where "artists"."id" = $1 for key share');
  expect(state.queries[6]!.sql).toContain('update "tracks"');
});

test("renaming a child retries under its new owner when its artist is merged away", async () => {
  let owner = 1;
  state.handler = (query, params) => {
    if (query.includes('from "tracks"')) return [[owner]];
    if (query.endsWith("for key share")) {
      if (params[0] === 2) return [[2]];
      owner = 2;
      return [];
    }
    if (query.startsWith('update "tracks"')) return [[5]];
  };

  await repo.rename("track", 5, "New", "new");

  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.queries.filter(({ sql }) => sql.endsWith("for key share")).map(({ params }) => params)).toEqual([
    [1],
    [2],
  ]);
  expect(state.queries.filter(({ sql }) => sql.startsWith('update "tracks"')).map(({ params }) => params)).toEqual([
    ["New", "new", 5, 2],
  ]);
});

test("orphans list and count unscoped catalogue rows in one page", async () => {
  state.rows = [[1, "Lost", "Artist", 100, 0, 7]];
  expect(await repo.orphansPage("track", false, 10)).toEqual({
    items: [{ id: 1, name: "Lost", artist: "Artist", createdAt: 100, basePlaycount: 0 }],
    total: 7,
  });
  const [trackQuery] = state.queries;
  expect(trackQuery!.sql).toContain('"scrobbles"."track_id" = "tracks"."id"');
  expect(trackQuery!.sql).toContain('from "recording_mbids"');
  expect(trackQuery!.sql).toContain('"tracks"."base_playcount" =');
  expect(trackQuery!.sql).toContain('"tracks"."base_listeners" =');
  expect(trackQuery!.sql).toContain("union all");
  expect(trackQuery!.sql).toContain(') "orphan_page" inner join "tracks"');

  state.rows = [[3, "A", null, 100, 0, 3]];
  expect((await repo.orphansPage("artist", true, 10)).total).toBe(3);
  expect(state.queries[1]!.sql).toContain('from "rec_dislikes"');
  expect(state.queries[1]!.sql).not.toContain('"artists"."base_listeners" =');

  state.rows = [];
  expect(await repo.orphansPage("album", false, 10)).toEqual({ items: [], total: 0 });
  expect(state.queries[2]!.sql).toContain('from "now_playing"');
  expect(state.queries).toHaveLength(3);
});

test("deleting orphans rechecks them and audits only what is still orphaned", async () => {
  state.handler = (query) => {
    if (query.includes("for update")) return [[1], [2]];
    if (query.includes('inner join "artists"'))
      return [
        [1, "Lost", "Artist", 3],
        [2, "Used", "Artist", 3],
      ];
    if (query.startsWith('delete from "tracks"')) return [[1]];
    return [];
  };

  expect(
    await repo.deleteOrphans("track", [1, 2], actor, (ids, names) => ({ action: "catalogue.orphans", ids, names }))
  ).toBe(1);

  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.calls.some((call) => call[0] === "moveRefs")).toBe(false);
  expect(state.queries[0]!.sql).toEndWith("for update");
  expect(state.queries[0]!.sql).not.toContain("not exists");
  expect(state.queries[2]!.sql).toStartWith('delete from "tracks"');
  expect(state.queries[2]!.sql).toContain('"scrobbles"."track_id" = "tracks"."id"');
  expect(state.queries[2]!.sql).toContain('"catalogue_refs"."item_id" = "tracks"."id"');
  expect(state.audits[0]![2]).toEqual({ action: "catalogue.orphans", ids: [1], names: ["Lost by Artist"] });
});

test("tagRows and tagCount apply the name pattern", async () => {
  state.handler = (query) => (query.includes('group by "taggings"."tag_id"') ? [[1, 1]] : [[1, "rock", 3, 2]]);

  expect(await repo.tagRows("%rock%", false, { limit: 10, offset: 0 })).toEqual([
    { id: 1, name: "rock", uses: 3, users: 2, imported: 1 },
  ]);
  expect(state.queries[0]!.sql).toContain('"tags"."use_count"');
  expect(state.queries[0]!.sql).toContain('"tags"."name_norm" LIKE');
  expect(state.queries[1]!.sql).toContain('"taggings"."user_id" is null');

  state.handler = null;
  state.rows = [[5]];
  expect(await repo.tagCount("%rock%")).toBe(5);
});

test("deleting a tag removes every reference and returns its use count", async () => {
  state.handler = (query) => (query.startsWith("select count(*) from") ? [[3]] : []);

  expect(await repo.deleteTag(1, actor, (uses) => ({ action: "tag.delete", uses }))).toBe(3);

  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.queries.some((query) => query.sql.startsWith('delete from "taggings"'))).toBe(true);
  expect(state.queries.some((query) => query.sql.startsWith('delete from "tags"'))).toBe(true);
  expect(state.audits[0]![2]).toEqual({ action: "tag.delete", uses: 3 });
});
