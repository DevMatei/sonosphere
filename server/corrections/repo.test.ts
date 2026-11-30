import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Tx } from "../db/client";
import type { SweepResult, Titles } from "./repo";

type Query = { sql: string; params: unknown[] };

const state = {
  responses: [] as unknown[][],
  queries: [] as Query[],
  events: [] as string[],
  failOn: "",
};

const db = drizzle(async (sql, params) => {
  state.queries.push({ sql, params });
  if (state.failOn && sql.includes(state.failOn)) throw new Error("query failed");
  return { rows: state.responses.shift() ?? [] };
});

mock.module("../db/client", () => ({
  db,
  transact: async <T>(fn: (connection: Tx) => Promise<T>): Promise<T> => {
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

const repo = await import("./repo");

beforeEach(() => {
  state.responses = [];
  state.queries = [];
  state.events = [];
  state.failOn = "";
});

test("a sweep without rules only records that it ran", async () => {
  const statuses: SweepResult[] = [];

  const result = await repo.sweep({ artistCase: new Map(), artistMove: new Map(), titles: new Map() }, (r) => {
    statuses.push(r);
    return `ran ${r.fixed}/${r.renamed}/${r.clashes}`;
  });

  expect(result).toEqual({ fixed: 0, renamed: 0, clashes: 0 });
  expect(statuses).toEqual([{ fixed: 0, renamed: 0, clashes: 0 }]);
  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.sql).toContain('insert into "meta"');
  expect(state.queries[0]!.sql).toContain("on conflict");
  expect(state.queries[0]!.params).toEqual(["corrections", "ran 0/0/0", "ran 0/0/0"]);
});

test("a sweep recases artists, moves artists and both album and track titles", async () => {
  const titles = new Map<string, Titles>([
    [
      "glass harbor",
      {
        fix: new Map([["old name", "Old Name"]]),
        move: new Map([["was", "Now"]]),
      },
    ],
  ]);

  state.responses = [
    [[1], [2]],
    [{ renamed: 1, clashes: 2 }],
    [[1]],
    [{ renamed: 2, clashes: 0 }],
    [[1], [2], [3]],
    [{ renamed: 4, clashes: 1 }],
    [],
  ];

  let saved = "";
  const result = await repo.sweep(
    {
      artistCase: new Map([
        ["ac/dc", "AC/DC"],
        ["bjork", "Björk"],
      ]),
      artistMove: new Map([["the beatles", "The Beatles"]]),
      titles,
    },
    (r) => {
      saved = `${r.fixed}:${r.renamed}:${r.clashes}`;
      return saved;
    }
  );

  expect(result).toEqual({ fixed: 6, renamed: 7, clashes: 3 });
  expect(saved).toBe("6:7:3");
  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.queries).toHaveLength(7);

  const [recaseArtists, moveArtists, albumRecase, albumMove, trackRecase, trackMove, meta] = state.queries;
  expect(recaseArtists!.sql.toLowerCase()).toContain('update "artists"');
  expect(recaseArtists!.sql.toLowerCase()).toContain("unnest");
  expect(recaseArtists!.params.slice(0, 2)).toEqual([
    ["ac/dc", "bjork"],
    ["AC/DC", "Björk"],
  ]);

  expect(moveArtists!.sql.toLowerCase()).toContain("with candidates");
  expect(moveArtists!.sql.toLowerCase()).toContain("row_number()");
  expect(moveArtists!.params.slice(0, 3)).toEqual([["the beatles"], ["The Beatles"], ["the beatles"]]);

  expect(albumRecase!.sql.toLowerCase()).toContain('update "albums"');
  expect(albumRecase!.params.slice(0, 3)).toEqual([["glass harbor"], ["old name"], ["Old Name"]]);

  expect(albumMove!.sql.toLowerCase()).toContain('update "albums"');
  expect(albumMove!.params.slice(0, 4)).toEqual([["glass harbor"], ["was"], ["Now"], ["now"]]);

  expect(trackRecase!.sql.toLowerCase()).toContain('update "tracks"');
  expect(trackMove!.sql.toLowerCase()).toContain('update "tracks"');
  expect(meta!.params[0]).toBe("corrections");
  expect(meta!.params[1]).toBe("6:7:3");
});

test("clashes are counted from the move query", async () => {
  state.responses = [
    [{ renamed: 0, clashes: 0 }],
    [[1]],
    [{ renamed: 0, clashes: 1 }],
    [[1]],
    [{ renamed: 0, clashes: 1 }],
    [],
  ];

  const result = await repo.sweep(
    {
      artistCase: new Map(),
      artistMove: new Map([["old", "New"]]),
      titles: new Map([
        [
          "artist",
          {
            fix: new Map([["a", "A"]]),
            move: new Map([["b", "B"]]),
          },
        ],
      ]),
    },
    () => ""
  );

  expect(result).toEqual({ fixed: 2, renamed: 0, clashes: 2 });
});

test("a failed meta write rolls the whole sweep back", async () => {
  state.failOn = 'insert into "meta"';

  await expect(
    repo.sweep({ artistCase: new Map([["a", "A"]]), artistMove: new Map(), titles: new Map() }, () => "status")
  ).rejects.toThrow("Failed query");
  expect(state.events).toEqual(["begin", "rollback"]);
});
