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

test("due claims each queue item for one worker", async () => {
  state.rows = [
    [
      { kind: "artist", id: 2 },
      { kind: "user", id: 7 },
    ],
  ];

  expect(await repo.due(50)).toEqual([
    { kind: "artist", id: 2 },
    { kind: "user", id: 7 },
  ]);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain("FOR UPDATE SKIP LOCKED");
  expect(query!.sql).toContain("RETURNING");
  expect(query!.params).toEqual([300, 50]);
});

test("queueChanged captures a short fence and only queues a bounded ID range", async () => {
  state.rows = [[{ mark: null, last: 10_000 }]];

  expect(await repo.queueChanged(200)).toBe(true);

  const queues = state.queries.filter((q) => q.sql.toLowerCase().includes('insert into "taste_queue"'));
  expect(queues).toHaveLength(1);
  expect(state.queries[0]!.sql).toContain("pg_try_advisory_xact_lock");
  expect(queues[0]!.sql).not.toContain("advisory");
  expect(queues[0]!.params).toEqual([0, 2000, expect.any(Number)]);
});

test("queueChanged does not wait for active scrobble writers", async () => {
  expect(await repo.queueChanged(200)).toBe(true);
  expect(state.queries).toHaveLength(1);
});

test("saveSimilar stores each computed match once in canonical order", async () => {
  await repo.saveSimilar(5, [
    { id: 2, score: 0.4 },
    { id: 9, score: 0.7 },
  ]);

  expect(state.queries).toHaveLength(2);
  const [del, ins] = state.queries;
  expect(del!.sql).toContain("delete");
  expect(del!.sql).toContain('"similar_id"');
  expect(ins!.sql).toContain("insert");
  expect(ins!.params).toEqual([2, 5, 0.4, 5, 9, 0.7, "computed"]);
});

test("saveSimilar only clears computed matches", async () => {
  await repo.saveSimilar(5, []);

  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.params).toContain("computed");
});

test("similarIds reads matches stored in either direction", async () => {
  state.rows = [[{ id: 9, score: 0.7 }]];

  expect(await repo.similarIds(5, 6)).toEqual([{ id: 9, score: 0.7 }]);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain("UNION ALL");
  expect(query!.params).toEqual([5, 5, 6]);
});

test("similarAmong keeps only pairs inside the given artists", async () => {
  state.rows = [[{ from: 1, id: 2, score: 0.5 }]];

  expect(await repo.similarAmong([1, 2])).toEqual([{ from: 1, id: 2, score: 0.5 }]);

  const [query] = state.queries;
  expect(query!.sql).not.toContain("UNION");
  expect(query!.params).toEqual([1, 2, 1, 2]);
});

test("similarFor reads both directions without repeating a pair", async () => {
  state.rows = [[{ from: 1, id: 2, score: 0.5 }]];

  expect(await repo.similarFor([1, 2])).toEqual([{ from: 1, id: 2, score: 0.5 }]);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain("UNION");
  expect(query!.params).toEqual([1, 2, 1, 2]);
});

test("topTrackIdsByArtist ranks every artist's tracks in one query", async () => {
  state.rows = [
    [
      { artist: 1, id: 11 },
      { artist: 2, id: 21 },
    ],
  ];

  expect(await repo.topTrackIdsByArtist([1, 2], 5)).toEqual(
    new Map([
      [1, [11]],
      [2, [21]],
    ])
  );

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain("ROW_NUMBER() OVER (PARTITION BY");
  expect(query!.sql).toContain('"track_artists"');
  expect(query!.params).toEqual([1, 2, 1, 2, 1, 2, 5]);
});

test("topTrackIdsByArtist skips the query without artists", async () => {
  expect(await repo.topTrackIdsByArtist([], 5)).toEqual(new Map());
  expect(state.queries).toEqual([]);
});

test("similarArtistRows counts listeners for the limited matches in one query", async () => {
  state.rows = [[{ id: 2, name: "Two", image: null, match: 0.5, listeners: 9 }]];

  expect(await repo.similarArtistRows(1, 12)).toEqual([{ id: 2, name: "Two", image: null, match: 0.5, listeners: 9 }]);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain("WITH matched AS");
  expect(query!.sql).toContain("UNION ALL");
  expect(query!.sql).toContain("GROUP BY");
  expect(query!.sql).not.toContain("SELECT COUNT(*) FROM");
  expect(query!.params).toEqual([1, 1, 12]);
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

test("artistVectors decodes the model once and reuses it", async () => {
  state.rows = [
    [
      [11, Buffer.from(new Float32Array([1, 2, 3, 4]).buffer)],
      [12, Buffer.from(new Float32Array([5, 6, 7, 8]).buffer)],
    ],
  ];

  const first = await repo.artistVectors(1_000, 4);
  expect(first.ids).toEqual([11, 12]);
  expect([...first.vecs]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);

  expect(await repo.artistVectors(1_000, 4)).toBe(first);
  expect(state.queries).toHaveLength(1);
});

test("neighbourArtists materialises each neighbour's top artists once", async () => {
  state.rows = [[{ id: 2, w: 12 }]];

  expect(await repo.neighbourArtists(7, 30, 100)).toEqual([{ id: 2, w: 12 }]);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain("top AS MATERIALIZED");
  expect(query!.sql).toContain("CROSS JOIN LATERAL");
  expect(query!.params).toEqual([7, 30, 100]);
});

test("neighbourTracks materialises each neighbour's top tracks once", async () => {
  state.rows = [[{ id: 11, artist: 2, w: 12 }]];

  expect(await repo.neighbourTracks(7, 30, 50)).toEqual([{ id: 11, artist: 2, w: 12 }]);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain("top AS MATERIALIZED");
  expect(query!.sql).toContain("CROSS JOIN LATERAL");
  expect(query!.params).toEqual([7, 30, 50, 7, 2]);
});

test("trackCards reads play totals and listener counts in one grouped join", async () => {
  state.rows = [
    [
      [11, "Title", 180, "Artist", "Album", null, 10, 2, 1],
      [12, "Other", null, "Artist", null, "cover.jpg", 4, 1, 0],
    ],
  ];

  const cards = await repo.trackCards([11, 12], 7);
  expect(cards).toMatchObject([
    { id: 11, playcount: 10, listeners: 2, loved: 1 },
    { id: 12, playcount: 4, listeners: 1, loved: 0 },
  ]);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain("group by");
  expect(query!.sql).toContain('"loved_tracks"');
  expect(query!.sql).not.toContain("(SELECT SUM(plays)");
  expect(query!.sql).not.toContain("(SELECT COUNT(*)");
});

test("unplayedTopTracks counts listeners once for all candidate tracks", async () => {
  state.rows = [[{ id: 11, artist: 1, r: 1 }]];

  expect(await repo.unplayedTopTracks([1, 2], 7, 3)).toEqual([{ id: 11, artist: 1, r: 1 }]);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain("WITH candidates AS");
  expect(query!.sql).toContain("GROUP BY ut.track_id");
  expect(query!.sql).not.toContain("NOT EXISTS");
  expect(query!.params).toEqual([1, 2, 7, 2, 3]);
});

test("unplayedTopTracks skips the query without artists", async () => {
  expect(await repo.unplayedTopTracks([], 7, 3)).toEqual([]);
  expect(state.queries).toEqual([]);
});

test("knownArtists reads every artist past the play threshold in one query", async () => {
  state.rows = [[[2], [5]]];

  expect(await repo.knownArtists(7, 3)).toEqual([{ id: 2 }, { id: 5 }]);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('"user_artists"');
  expect(query!.params).toEqual([7, 3]);
});

test("userSimilarity computes the dot product and both lengths together", async () => {
  state.rows = [[{ dot: 4, na: 2, nb: 8 }]];

  expect(await repo.userSimilarity(7, 9)).toBeCloseTo(1);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain("SUM(ln(1 +");
  expect(query!.params).toEqual([9, 7, 7, 9]);
});

test("userSimilarity never reports more than a full match", async () => {
  state.rows = [[{ dot: 12, na: 2, nb: 2 }]];

  expect(await repo.userSimilarity(7, 9)).toBe(1);
});

test("sharedArtistsByNeighbour ranks each neighbour from a bounded library", async () => {
  state.rows = [
    [
      { neighbour_id: 8, name: "A", image: null, weight: 5 },
      { neighbour_id: 9, name: "B", image: "b.jpg", weight: 3 },
    ],
  ];

  expect(await repo.sharedArtistsByNeighbour(7, [8, 9], 3)).toEqual(
    new Map([
      [8, [{ name: "A", image: null, weight: 5 }]],
      [9, [{ name: "B", image: "b.jpg", weight: 3 }]],
    ])
  );

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain("WITH mine AS MATERIALIZED");
  expect(query!.sql).toContain("CROSS JOIN LATERAL");
  expect(query!.sql).not.toContain("ROW_NUMBER");
  expect(query!.params).toEqual([7, 500, 8, 9, 3]);
});

test("sharedArtistsByNeighbour skips the query without neighbours", async () => {
  expect(await repo.sharedArtistsByNeighbour(7, [], 3)).toEqual(new Map());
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
