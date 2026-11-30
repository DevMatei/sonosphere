import { beforeEach, expect, mock, test } from "bun:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pg-proxy";
import { users } from "../db/schema";
import type { Tx } from "../db/client";

type Query = { sql: string; params: unknown[] };

const state = {
  rows: [] as unknown[][],
  queries: [] as Query[],
  events: [] as string[],
  credits: null as boolean | null,
  comment: "",
  creditAsks: [] as { recordings: string[]; mbid: string }[],
};

const base = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  return { rows: state.rows.shift() ?? [] };
});
const conn = Object.assign(base, {
  transaction: async <T>(job: (inner: typeof base) => Promise<T>): Promise<T> => {
    state.events.push("begin");
    try {
      const result = await job(base);
      state.events.push("commit");
      return result;
    } catch (error) {
      state.events.push("rollback");
      throw error;
    }
  },
});

mock.module("../db/client", () => ({
  db: conn,
  transact: async <T>(job: (tx: Tx) => Promise<T>): Promise<T> => job(conn as unknown as Tx),
}));
mock.module("../listening/loved", () => ({ withLoved: async (rows: unknown[]) => rows, lovedBy: () => sql`false` }));
mock.module("../users/repo", () => ({
  openListener: () => sql`true`,
  publicCols: { id: users.id, username: users.username },
}));
mock.module("../users/appearance", () => ({ withCosmetics: async (rows: unknown[]) => rows }));
mock.module("../metadata/mbdb", () => ({
  mbdbOn: true,
  creditsAny: async (recordings: string[], mbid: string) => {
    state.creditAsks.push({ recordings, mbid });
    return state.credits;
  },
  artistComment: async () => state.comment,
}));
mock.module("../events/lineup", () => ({ eventLineups: async () => new Map() }));

const repo = await import("./repo");

beforeEach(() => {
  state.rows = [];
  state.queries = [];
  state.events = [];
  state.credits = true;
  state.comment = "Japanese heavy metal band";
  state.creditAsks = [];
});

test("a conflicting MusicBrainz id asks for evidence instead of guessing", async () => {
  state.rows = [[[3, "mbid-old"]], [], [["recording-a"]]];

  await expect(repo.getOrCreateArtistTx(conn as unknown as Tx, "Artist", "mbid-new")).rejects.toThrow(
    "MusicBrainz evidence needed for artist name collision"
  );

  expect(state.queries).toHaveLength(3);
  expect(state.queries[2]!.sql).toContain('from "recording_mbids"');
});

test("withArtistEvidence retries with the comment and creates the disambiguated artist", async () => {
  state.rows = [[[3, "mbid-old"]], [], [["recording-a"]], [], [["recording-a"]], [[3, "mbid-old"]], [], [], [[9]]];

  const id = await repo.withArtistEvidence((evidence) =>
    repo.getOrCreateArtistTx(conn as unknown as Tx, "ACE", "mbid-new", evidence)
  );

  expect(id).toBe(9);
  expect(state.creditAsks).toEqual([{ recordings: ["recording-a"], mbid: "mbid-old" }]);
  expect(state.queries).toHaveLength(9);
  const insert = state.queries[8]!;
  expect(insert.sql).toContain('insert into "artists"');
  expect(insert.params[0]).toBe("ACE (Japanese heavy metal band)");
  expect(insert.params[1]).toBe("ace (japanese heavy metal band)");
  expect(insert.params[2]).toBe("Japanese heavy metal band");
  expect(insert.params[4]).toBe("mbid-new");
});

test("a taken comment reads the used disambiguations and takes the next number", async () => {
  state.rows = [[[3, "mbid-old"]], [], [["ace (japanese heavy metal band)"], ["ace (2)"]], [[9]]];
  const evidence = {
    credits: new Map([["3:mbid-old", true]]),
    comments: new Map([["mbid-new", "Japanese heavy metal band"]]),
  };

  expect(await repo.getOrCreateArtistTx(conn as unknown as Tx, "ACE", "mbid-new", evidence)).toBe(9);

  expect(state.queries[2]!.sql).toContain("like");
  expect(state.queries[2]!.params).toEqual(["ace (%"]);
  const insert = state.queries[3]!;
  expect(insert.params[0]).toBe("ACE (3)");
  expect(insert.params[2]).toBe("3");
});

test("a recorded credit conflict skips the recording scan next time", async () => {
  state.credits = false;
  state.rows = [
    [[3, "mbid-old"]],
    [],
    [["recording-a"]],
    [],
    [["recording-a"]],
    [],
    [[3, "mbid-old"]],
    [],
    [[3]],
    [[3, "mbid-old"]],
    [],
    [["recording-a"]],
    [["mbid-old"]],
    [[3, "mbid-old"]],
    [],
    [[3]],
  ];

  const run = () =>
    repo.withArtistEvidence((evidence) =>
      repo.getOrCreateArtistTx(conn as unknown as Tx, "Artist", "mbid-new", evidence)
    );

  expect(await run()).toBe(3);
  expect(await run()).toBe(3);

  expect(state.creditAsks).toHaveLength(1);
  expect(state.queries.some((query) => query.sql.includes('insert into "artist_mbid_conflicts"'))).toBe(true);
});

test("an unknown MusicBrainz answer keeps the existing artist", async () => {
  state.rows = [[[3, "mbid-old"]], []];

  const id = await repo.withArtistEvidence(async (evidence) => {
    evidence.credits.set("3:mbid-old", null);
    return repo.getOrCreateArtistTx(conn as unknown as Tx, "Artist", "mbid-new", evidence);
  });

  expect(id).toBe(3);
  expect(state.queries).toHaveLength(2);
});
