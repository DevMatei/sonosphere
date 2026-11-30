import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";

type Query = { sql: string; params: unknown[] };

const state = {
  rows: [] as unknown[][],
  queries: [] as Query[],
};

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  return { rows: state.rows.shift() ?? [] };
});

mock.module("../db/client", () => ({
  db: tx,
  transact: async <T>(fn: (connection: typeof tx) => Promise<T>): Promise<T> => fn(tx),
  transactRetry: async <T>(fn: (connection: typeof tx) => Promise<T>): Promise<T> => fn(tx),
  retrySql: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
  databaseUrl: "postgres://test",
}));

const repo = await import("./repo");

beforeEach(() => {
  state.rows = [];
  state.queries = [];
});

test("artistOverlap reads each fan's top artists in one query", async () => {
  state.rows = [
    [
      { id: 2, dot: 4, own: 2, fans: 3 },
      { id: 5, dot: 1, own: 2, fans: 3 },
    ],
  ];

  expect(await repo.artistOverlap(1, 200, 400)).toEqual({
    own: 2,
    fans: 3,
    others: [
      { id: 2, dot: 4 },
      { id: 5, dot: 1 },
    ],
  });

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain("CROSS JOIN LATERAL");
  expect(query!.params).toEqual([1, 200, 1, 500, 400]);
});

test("artistOverlap reports no fans when there is no overlap", async () => {
  expect(await repo.artistOverlap(1, 200, 400)).toEqual({ own: 0, fans: 0, others: [] });
});

test("similarArtistRows counts listeners for the limited matches in one query", async () => {
  state.rows = [[{ id: 2, name: "Two", image: null, match: 0.5, listeners: 9 }]];

  expect(await repo.similarArtistRows(1, 12)).toEqual([{ id: 2, name: "Two", image: null, match: 0.5, listeners: 9 }]);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain("WITH matched AS");
  expect(query!.sql).toContain("GROUP BY");
  expect(query!.sql).not.toContain("SELECT COUNT(*) FROM");
  expect(query!.params).toEqual([1, 12]);
});

test("artistCards counts listeners for every card in one query", async () => {
  state.rows = [[{ id: 2, name: "Two", image: null, listeners: 9 }]];

  expect(await repo.artistCards([2, 3])).toEqual([{ id: 2, name: "Two", image: null, listeners: 9 }]);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain("LEFT JOIN");
  expect(query!.sql).toContain("GROUP BY");
  expect(query!.params).toEqual([2, 3, 2, 3]);
});

test("artistCards skips the query for an empty list", async () => {
  expect(await repo.artistCards([])).toEqual([]);
  expect(state.queries).toEqual([]);
});

test("topListeners filters private users once for every seed artist", async () => {
  state.rows = [
    [
      { artist: 1, user: 7, w: 2 },
      { artist: 1, user: 8, w: 1 },
      { artist: 2, user: 9, w: 3 },
    ],
  ];

  expect(await repo.topListeners([1, 2], 200)).toEqual(
    new Map([
      [
        1,
        [
          { user: 7, w: 2 },
          { user: 8, w: 1 },
        ],
      ],
      [2, [{ user: 9, w: 3 }]],
    ])
  );

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain("WITH open AS MATERIALIZED");
  expect(query!.sql).toContain("CROSS JOIN LATERAL");
  expect(query!.sql).not.toContain('JOIN "users"');
  expect(query!.params).toEqual([1, 2, 200]);
});
