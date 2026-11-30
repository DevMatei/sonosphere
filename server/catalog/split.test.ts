import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Tx } from "../db/client";

type Query = { sql: string; params: unknown[] };

const state = {
  rows: [] as unknown[][],
  queries: [] as Query[],
  events: [] as string[],
  credits: new Map<string, { mbid: string; name: string }>(),
  creditAsks: [] as string[][],
  claim: true,
  claimCalls: [] as { id: number; set: unknown }[],
  artists: [] as { name: string; mbid: string | null }[],
  destinations: new Map<string, number>(),
  albumFallbacks: [] as { artistId: number; title: string }[],
};

const base = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  return { rows: state.rows.shift() ?? [] };
});
const conn = Object.assign(base, {
  transaction: async <T>(job: (inner: typeof base) => Promise<T>): Promise<T> => job(base),
});

mock.module("../db/client", () => ({
  db: conn,
  transact: async <T>(job: (tx: Tx) => Promise<T>): Promise<T> => {
    state.events.push("begin");
    try {
      const result = await job(conn as unknown as Tx);
      state.events.push("commit");
      return result;
    } catch (error) {
      state.events.push("rollback");
      throw error;
    }
  },
}));
mock.module("../metadata/mbdb", () => ({
  firstCredits: async (recordings: string[]) => {
    state.creditAsks.push(recordings);
    return state.credits;
  },
}));
mock.module("./artist-mbid", () => ({
  updateArtistMbid: async (_tx: unknown, id: number, set: unknown) => {
    state.claimCalls.push({ id, set });
    return state.claim;
  },
}));
mock.module("./repo", () => ({
  withArtistEvidence: async <T>(job: (evidence: unknown) => Promise<T>): Promise<T> =>
    job({ credits: new Map(), comments: new Map() }),
  getOrCreateArtistTx: async (_tx: unknown, name: string, mbid: string | null) => {
    state.artists.push({ name, mbid });
    return state.destinations.get(mbid ?? "") ?? 20;
  },
  getOrCreateAlbumTx: async (_tx: unknown, artistId: number, title: string) => {
    state.albumFallbacks.push({ artistId, title });
    return 99;
  },
}));

mock.module("../../shared/log", () => ({
  logger: () => ({ debug() {}, info() {}, warn() {}, error() {} }),
}));

const { apply, applyAll, plans } = await import("./split");

const ownedRow = (id: number, titleNorm: string) => [id, titleNorm, titleNorm];

const plan = () => ({
  artistId: 10,
  name: "Artist",
  mbid: "old",
  keep: "new",
  move: new Map([["other", [1, 2]]]),
});

beforeEach(() => {
  state.rows = [];
  state.queries = [];
  state.events = [];
  state.credits = new Map();
  state.creditAsks = [];
  state.claim = true;
  state.claimCalls = [];
  state.artists = [];
  state.destinations = new Map();
  state.albumFallbacks = [];
});

test("plans finds an artist whose recording is credited to a different MusicBrainz id", async () => {
  state.rows = [[["recording-1", 1, 10, "Artist", "artist", "old"]], [[1, 5]]];
  state.credits = new Map([["recording-1", { mbid: "new", name: "Artist" }]]);

  const found = await plans();

  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ artistId: 10, name: "Artist", mbid: "old", keep: "new" });
  expect(found[0]!.move).toEqual(new Map());
  expect(state.creditAsks).toEqual([["recording-1"]]);
  expect(state.queries[0]!.sql).toContain('"artists"."disambig" =');
  expect(state.queries[1]!.sql).toContain("group by");
  expect(state.queries[1]!.params).toEqual([1]);
});

test("plans keeps the credited id with the most plays and moves the others", async () => {
  state.rows = [
    [
      ["r1", 1, 10, "Artist", "artist", "old"],
      ["r2", 2, 10, "Artist", "artist", "old"],
    ],
    [
      [1, 10],
      [2, 1],
    ],
  ];
  state.credits = new Map([
    ["r1", { mbid: "first", name: "Artist" }],
    ["r2", { mbid: "second", name: "Artist" }],
  ]);

  const [found] = await plans();

  expect(found!.keep).toBe("first");
  expect(found!.move).toEqual(new Map([["second", [2]]]));
});

test("an id the artist already has wins a tied play count", async () => {
  state.rows = [
    [
      ["r1", 1, 10, "Artist", "artist", "old"],
      ["r2", 2, 10, "Artist", "artist", "old"],
    ],
    [
      [1, 5],
      [2, 5],
    ],
  ];
  state.credits = new Map([
    ["r1", { mbid: "old", name: "Artist" }],
    ["r2", { mbid: "new", name: "Artist" }],
  ]);

  const [found] = await plans();

  expect(found!.keep).toBe("old");
  expect(found!.move).toEqual(new Map([["new", [2]]]));
});

test("a recording credited to one artist under another name is ignored", async () => {
  state.rows = [[["r1", 1, 10, "Artist", "artist", "old"]]];
  state.credits = new Map([["r1", { mbid: "new", name: "Someone Else" }]]);

  expect(await plans()).toEqual([]);
  expect(state.queries).toHaveLength(1);
});

test("a recording with conflicting credits is ignored", async () => {
  state.rows = [
    [
      ["r1", 1, 10, "Artist", "artist", "old"],
      ["r2", 1, 10, "Artist", "artist", "old"],
    ],
  ];
  state.credits = new Map([
    ["r1", { mbid: "one", name: "Artist" }],
    ["r2", { mbid: "two", name: "Artist" }],
  ]);

  expect(await plans()).toEqual([]);
  expect(state.creditAsks).toEqual([["r1", "r2"]]);
  expect(state.queries).toHaveLength(1);
});

test("a recording with no MusicBrainz credit is ignored", async () => {
  state.rows = [[["r1", 1, 10, "Artist", "artist", "old"]]];

  expect(await plans()).toEqual([]);
  expect(state.creditAsks).toEqual([["r1"]]);
});

test("an artist already credited to its own id is not planned", async () => {
  state.rows = [[["r1", 1, 10, "Artist", "artist", "old"]]];
  state.credits = new Map([["r1", { mbid: "old", name: "Artist" }]]);

  expect(await plans()).toEqual([]);
  expect(state.queries).toHaveLength(1);
});

test("apply claims the kept id and moves the other tracks with their plays", async () => {
  state.rows = [
    [["taken"]],
    [
      [1, "fresh", 5],
      [2, "taken", 5],
    ],
    [],
    [],
    [[5], [6]],
    [[5]],
    [ownedRow(5, "album")],
    [],
    [],
    [],
    [],
    [],
  ];

  const result = await apply(plan());

  expect(state.claimCalls).toEqual([{ id: 10, set: { mbid: "new", metaAt: null } }]);
  expect(state.artists).toEqual([{ name: "Artist", mbid: "other" }]);
  expect(result).toEqual([{ mbid: "other", to: 20, tracks: [1], albums: [{ albumId: 5, to: 5 }] }]);
  expect(state.queries[0]!.sql).toContain('from "tracks"');
  expect(state.queries[1]!.sql).toContain('"tracks"."artist_id" =');
  expect(state.queries[2]!.sql).toContain('update "tracks"');
  expect(state.queries[3]!.sql).toContain('update "scrobbles"');
  expect(state.queries[11]!.sql).toContain('update "albums"');
  expect(state.events).toEqual(["begin", "commit"]);
});

test("apply re-files an album that still has the source artist's work", async () => {
  state.rows = [
    [],
    [[1, "fresh", 6]],
    [],
    [],
    [[6]],
    [],
    [ownedRow(6, "album")],
    [[6]],
    [],
    [],
    [[7, "album"]],
    [],
    [],
    [],
    [],
  ];

  const result = await apply({ ...plan(), move: new Map([["other", [1]]]) });

  expect(result).toEqual([{ mbid: "other", to: 20, tracks: [1], albums: [{ albumId: 6, to: 7 }] }]);
  expect(state.queries[11]!.sql.toLowerCase()).toContain("update album_tracks");
  expect(state.queries[11]!.sql.toLowerCase()).toContain("not exists");
  expect(state.queries[12]!.sql.toLowerCase()).toContain("delete from album_tracks");
  expect(state.queries[13]!.sql.toLowerCase()).toContain("update tracks");
  expect(state.queries[14]!.sql.toLowerCase()).toContain("update scrobbles");
});

test("apply asks for the destination album when no twin exists", async () => {
  state.rows = [[], [[1, "fresh", 6]], [], [], [[6]], [], [ownedRow(6, "album")], [[6]], [], [], [], [], [], [], []];

  expect((await apply({ ...plan(), move: new Map([["other", [1]]]) }))[0]!.albums).toEqual([{ albumId: 6, to: 99 }]);
  expect(state.albumFallbacks).toEqual([{ artistId: 20, title: "album" }]);
});

test("apply checks kept albums and moves their rows in one pass", async () => {
  state.rows = [
    [],
    [
      [1, "one", 5],
      [2, "two", 6],
    ],
    [],
    [],
    [[5], [6]],
    [],
    [ownedRow(5, "one"), ownedRow(6, "two")],
    [[5]],
    [],
    [],
    [
      [7, "one"],
      [8, "two"],
    ],
    [],
    [],
    [],
    [],
  ];

  const result = await apply({ ...plan(), move: new Map([["other", [1, 2]]]) });

  expect(result[0]!.albums).toEqual([
    { albumId: 5, to: 7 },
    { albumId: 6, to: 8 },
  ]);
  expect(state.queries[7]!.params).toContain(5);
  expect(state.queries[7]!.params).toContain(6);
  expect(state.queries[10]!.params).toContain("one");
  expect(state.queries[10]!.params).toContain("two");
  expect(state.queries[11]!.params).toEqual(expect.arrayContaining([5, 7, 6, 8]));
});

test("apply skips tracks whose title already exists for the destination", async () => {
  state.rows = [[["taken"]], [[1, "taken", 5]]];

  expect((await apply({ ...plan(), move: new Map([["other", [1]]]) }))[0]).toEqual({
    mbid: "other",
    to: 20,
    tracks: [],
    albums: [],
  });
  expect(state.queries).toHaveLength(2);
});

test("apply refuses to continue when the kept id cannot be claimed", async () => {
  state.claim = false;

  await expect(apply(plan())).rejects.toThrow("Could not assign new to artist 10");
  expect(state.artists).toEqual([]);
  expect(state.queries).toEqual([]);
  expect(state.events).toEqual(["begin", "rollback"]);
});

test("apply skips the claim when the artist already has the kept id", async () => {
  const result = await apply({ ...plan(), mbid: "new", move: new Map() });

  expect(result).toEqual([]);
  expect(state.claimCalls).toEqual([]);
  expect(state.artists).toEqual([]);
  expect(state.queries).toEqual([]);
});

test("applyAll runs plans with bounded concurrency and continues after a failure", async () => {
  let active = 0;
  let peak = 0;
  const done: number[] = [];

  await applyAll([plan(), { ...plan(), artistId: 11 }, { ...plan(), artistId: 12 }], async (p) => {
    active++;
    peak = Math.max(peak, active);
    await Bun.sleep(5);
    active--;
    if (p.artistId === 11) throw new Error("boom");
    done.push(p.artistId);
    return p.artistId;
  });

  expect(peak).toBe(2);
  expect(done.sort()).toEqual([10, 12]);
});
