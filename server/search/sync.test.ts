import { beforeEach, expect, mock, test } from "bun:test";

type Row = Record<string, unknown>;
type Query = { text: string; params: unknown[] };
type Batch = { members: string[]; progress?: unknown };
const DIRTY = "search:dirty";
const CHILDREN = "search:dirty-artist-children";

const state = {
  queue: [] as string[],
  children: [] as string[],
  claims: new Map<string, Batch>(),
  notify: undefined as ((msg: string) => void) | undefined,
  queries: [] as Query[],
  batches: [] as unknown[][],
  byId: {} as Record<string, Row[]>,
  byArtist: {} as Record<string, Row[]>,
  sweep: {} as Record<string, Row[][]>,
  listeners: [] as Row[],
  json: new Map<string, unknown>(),
  rejectQueue: false,
  rejectBulk: false,
  deletes: 0,
  writes: [] as string[],
  scans: 0,
  stall: false,
};

const artists = Array.from({ length: 30 }, (_, i) => ({
  id: i + 1,
  name: `Artist ${i + 1}`,
  image: null,
  listeners: 30 - i,
}));

const cursor = (pages: Row[][]) => ({
  async *[Symbol.asyncIterator]() {
    for (const page of pages) yield page;
  },
});

const unsafe = (text: string, params: unknown[] = []) => {
  state.queries.push({ text, params });
  const kind = text.includes("FROM artists") ? "artists" : text.includes("FROM albums") ? "albums" : "tracks";
  const rows = text.includes("FROM user_albums")
    ? state.listeners
    : text.includes("SELECT max(id)")
      ? [
          {
            albums: Math.max(0, ...(state.byArtist.albums ?? []).map((row) => Number(row.id))),
            tracks: Math.max(0, ...(state.byArtist.tracks ?? []).map((row) => Number(row.id))),
          },
        ]
      : text.includes("WHERE artist_id")
        ? (state.byArtist[kind] ?? [])
            .filter(
              ({ id, artistId }) =>
                (params[0] as number[]).includes(Number(artistId)) &&
                Number(id) > Number(params[1]) &&
                Number(id) <= Number(params[2])
            )
            .slice(0, Number(params[3]))
        : text.includes("WHERE x.id = ANY")
          ? (state.byId[kind] ?? []).filter(({ id }) => (params[0] as number[]).includes(Number(id)))
          : [];
  const query = Promise.resolve(rows) as Promise<Row[]> & { cursor: () => ReturnType<typeof cursor> };
  query.cursor = () => cursor(state.sweep[kind] ?? []);
  return query;
};

const client = {
  unsafe,
  listen: async (_channel: string, notify: (msg: string) => void) => {
    state.notify = notify;
    return { unlisten: async () => {} };
  },
};

mock.module("postgres", () => ({ default: () => client }));
mock.module("../db/client", () => ({ databaseUrl: "postgres://search.test" }));
mock.module("../kv", () => ({
  exclusive: async (_name: string, _ttl: number, job: () => Promise<unknown>) => job(),
  getJson: async (key: string) => state.json.get(key) ?? null,
  setJson: async (key: string, value: unknown) => {
    state.writes.push(key);
    state.json.set(key, value);
    if (state.stall) await new Promise(() => {});
  },
  setAdd: async (key: string, members: string[]) => {
    if (state.rejectQueue) return 0;
    const queue = key === DIRTY ? state.queue : state.children;
    for (const member of members) {
      if (!queue.includes(member)) queue.push(member);
    }
    return members.length;
  },
  setClaim: async (key: string, count: number) => {
    const active = state.claims.get(key);
    if (active) return active;
    const queue = key === DIRTY ? state.queue : state.children;
    if (!queue.length) return null;
    const batch = { members: queue.splice(0, count) };
    state.claims.set(key, batch);
    return batch;
  },
  setFinish: async (key: string, batch: Batch, progress?: unknown) => {
    expect(state.claims.get(key)).toBe(batch);
    if (progress === undefined) state.claims.delete(key);
    else state.claims.set(key, { ...batch, progress });
  },
  hitWindows: async () => 0,
  rateWindows: async () => [],
  attempt: async () => true,
  hits: async () => 0,
}));
mock.module("./es", () => ({
  esOn: true,
  putTemplate: async () => {},
  findAll: async () => [],
  es: async (_method: string, path: string, body?: unknown) => {
    if (path.startsWith("/_bulk")) {
      if (state.rejectBulk) throw new Error("bulk failed");
      state.batches.push(body as unknown[]);
    }
    if (path.includes("_delete_by_query")) state.deletes++;
    return { errors: false };
  },
  EsUnavailable: class EsUnavailable extends Error {},
}));
mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: null, actor: null }),
  tokenOf: () => "",
  impersonating: () => false,
}));
mock.module("../site/roles", () => ({ isStaff: () => false, isAdmin: () => false }));
mock.module("../site/audit", () => ({ audit: async () => {} }));
mock.module("../metadata/wanted", () => ({
  wantBare: (_kind: string, rows: unknown[]) => rows,
  wantCovers: (rows: unknown[]) => rows,
}));
mock.module("../metadata/mbdb", () => ({
  mbdbOn: false,
  artistHit: (d: unknown) => d,
  titleHit: (d: unknown) => d,
  searchArtists: async () => [],
  searchAlbums: async () => [],
  searchTracks: async () => [],
}));
mock.module("./repo", () => ({
  searchCatalogRows: async (kinds: string[]) => {
    state.scans++;
    return { artists: kinds.includes("artists") ? artists : [], albums: [], tracks: [] };
  },
  catalogRowsByIds: async () => ({ artists: [], albums: [], tracks: [] }),
  searchTags: async () => [],
  searchUsers: async () => ({ users: [], more: false }),
  withLoved: async (rows: unknown[]) => rows,
}));
mock.module("@sentry/bun", () => ({ captureException: () => {} }));
mock.module("../../shared/log", () => ({
  logger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }),
}));

const { flushSearchIndex, startSearchSync, sweepSearchIndex } = await import("./sync");
const { router } = await import("./routes");

beforeEach(() => {
  state.queue = [];
  state.children = [];
  state.claims.clear();
  state.queries = [];
  state.batches = [];
  state.byId = {};
  state.byArtist = {};
  state.sweep = {};
  state.listeners = [];
  state.json.clear();
  state.rejectQueue = false;
  state.rejectBulk = false;
  state.deletes = 0;
  state.writes = [];
  state.scans = 0;
  state.stall = false;
});

test("a rename queues its children and coalesces them with ordinary dirty IDs", async () => {
  state.queue = ["artists:1"];
  state.byId.artists = [{ id: 1, name: "Renamed", artist: null, pop: 4 }];
  state.byArtist.albums = [
    { id: 10, artistId: 1 },
    { id: 11, artistId: 1 },
  ];
  state.byArtist.tracks = [{ id: 20, artistId: 1 }];
  state.byId.albums = [
    { id: 10, name: "First", artist: "Renamed", pop: 1 },
    { id: 11, name: "Second", artist: "Renamed", pop: 2 },
  ];
  state.byId.tracks = [{ id: 20, name: "Song", artist: "Renamed", pop: 3 }];

  await flushSearchIndex();

  expect(state.batches).toHaveLength(1);
  expect(state.batches[0]).toEqual([
    { index: { _index: "ours_artists", _id: "1" } },
    expect.objectContaining({ name: "Renamed" }),
  ]);
  expect(state.children).toEqual(["1"]);

  state.queue.push("tracks:20");
  await flushSearchIndex();

  expect(state.batches[1]).toEqual([
    { index: { _index: "ours_albums", _id: "10" } },
    expect.objectContaining({ name: "First", artist: "Renamed" }),
    { index: { _index: "ours_albums", _id: "11" } },
    expect.objectContaining({ name: "Second", artist: "Renamed" }),
    { index: { _index: "ours_tracks", _id: "20" } },
    expect.objectContaining({ name: "Song", artist: "Renamed" }),
  ]);
  expect(state.claims.size).toBe(0);
});

test("bounded child pages make progress alongside dirty edits and retry from the last successful page", async () => {
  state.children = ["1"];
  state.byArtist.albums = Array.from({ length: 251 }, (_, i) => ({ id: i + 1, artistId: 1 }));
  state.byId.albums = state.byArtist.albums;
  state.byArtist.tracks = [{ id: 20, artistId: 1 }];
  state.byId.tracks = [{ id: 20 }, { id: 999 }];
  state.queue = Array.from({ length: 1500 }, (_, i) => `tracks:${i + 999}`);

  await flushSearchIndex();
  expect(state.batches[0]).toHaveLength(1751 + 252);
  expect(state.claims.get(CHILDREN)?.progress).toEqual({
    albums: { after: 250, through: 251 },
    tracks: { after: 20, through: 20 },
  });

  state.queue.push("tracks:999");
  state.byArtist.albums.push({ id: 252, artistId: 1 });
  state.rejectBulk = true;
  await expect(flushSearchIndex()).rejects.toThrow("bulk failed");
  expect(state.claims.get(DIRTY)?.members).toEqual(["tracks:999"]);
  expect(state.claims.get(CHILDREN)?.progress).toMatchObject({ albums: { after: 250, through: 251 } });

  state.rejectBulk = false;
  await flushSearchIndex();
  expect(state.batches[1]).toEqual([
    { index: { _index: "ours_albums", _id: "251" } },
    expect.anything(),
    { index: { _index: "ours_tracks", _id: "999" } },
    expect.anything(),
  ]);
  expect(state.claims.size).toBe(0);
});

test("a later rename starts a fresh scan even while the previous scan is active", async () => {
  state.children = ["1"];
  state.byArtist.albums = Array.from({ length: 251 }, (_, i) => ({ id: i + 1, artistId: 1 }));
  state.byId.albums = state.byArtist.albums;
  await flushSearchIndex();

  state.queue = ["artists:1"];
  state.byId.artists = [{ id: 1, name: "Renamed again" }];
  state.byId.albums = state.byId.albums.map((row) => ({ ...row, artist: "Renamed again" }));
  await flushSearchIndex();

  expect(state.children).toEqual(["1"]);
  await flushSearchIndex();
  expect(state.batches[2]?.slice(0, 2)).toEqual([
    { index: { _index: "ours_albums", _id: "1" } },
    expect.objectContaining({ artist: "Renamed again" }),
  ]);
});

test("album listener totals come from one grouped query per batch", async () => {
  state.queue = ["albums:10", "albums:11"];
  state.byId.albums = [
    { id: 10, name: "First", artist: "Artist", pop: 5 },
    { id: 11, name: "Second", artist: "Artist", pop: 2 },
  ];
  state.listeners = [{ id: 10, n: 3 }];

  await flushSearchIndex();

  expect(state.batches[0]).toEqual([
    { index: { _index: "ours_albums", _id: "10" } },
    expect.objectContaining({ pop: 8 }),
    { index: { _index: "ours_albums", _id: "11" } },
    expect.objectContaining({ pop: 2 }),
  ]);
  const selects = state.queries.filter((query) => query.text.includes("FROM albums x"));
  expect(selects).toHaveLength(1);
  expect(selects[0]!.text).not.toContain("SELECT count(*)");
  const counts = state.queries.filter((query) => query.text.includes("FROM user_albums"));
  expect(counts).toEqual([expect.objectContaining({ params: [[10, 11]] })]);
});

test("track documents use the trigger-maintained listener total", async () => {
  state.queue = ["tracks:20"];
  state.byId.tracks = [{ id: 20, name: "Song", artist: "Artist", pop: 9 }];

  await flushSearchIndex();

  expect(state.queries.some((query) => query.text.includes("user_tracks"))).toBe(false);
  expect(state.queries.find((query) => query.text.includes("FROM tracks x"))!.text).toContain("x.local_listeners");
  expect(state.batches[0]).toEqual([
    { index: { _index: "ours_tracks", _id: "20" } },
    expect.objectContaining({ pop: 9 }),
  ]);
});

test("an artist batch cannot be acknowledged until its child work is queued", async () => {
  state.queue = ["artists:1"];
  state.byId.artists = [{ id: 1, name: "Renamed" }];
  state.rejectQueue = true;

  await flushSearchIndex();
  expect(state.claims.get(DIRTY)?.members).toEqual(["artists:1"]);

  state.rejectQueue = false;
  await flushSearchIndex();
  expect(state.claims.has(DIRTY)).toBe(false);
  expect(state.children).toEqual(["1"]);
});

test("an overflowing artist notification schedules a resweep including its children", async () => {
  state.rejectQueue = true;
  startSearchSync();
  state.notify!("artists:20");

  await Bun.sleep(0);
  expect(state.json.get("search:resweep")).toEqual({ artists: 20, albums: 0, tracks: 0 });
});

test("a scheduled resweep walks only from the recorded id and leaves deletions to the daily sweep", async () => {
  state.json.set("search:resweep", { tracks: 42 });
  state.sweep.tracks = [[{ id: 42, name: "Song", artist: "Artist", pop: 9 }]];

  await sweepSearchIndex();

  const query = state.queries.find((q) => q.text.includes("FROM tracks x"))!;
  expect(query.text).toContain("WHERE x.id >= $1");
  expect(query.params).toEqual([42]);
  expect(state.deletes).toBe(0);
  expect(state.json.get("search:resweep")).toEqual({});
});

test("a deleted document is removed in the same batch", async () => {
  state.queue = ["albums:7"];
  state.byId.albums = [];

  await flushSearchIndex();

  expect(state.batches[0]).toEqual([{ delete: { _index: "ours_albums", _id: "7" } }]);
});

const lookup = async (page: number) => {
  const response = await router.handle(
    new Request(`http://localhost/api/search?q=artist&type=artists&limit=8&page=${page}`)
  );
  expect(response.status).toBe(200);
  return (await response.json()) as { artists: { id: number }[]; more: { artists: boolean } };
};

test("later pages slice the same ranked candidates without scanning again", async () => {
  const first = await lookup(1);
  const second = await lookup(2);

  expect(first.artists.map((a) => a.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(second.artists.map((a) => a.id)).toEqual([9, 10, 11, 12, 13, 14, 15, 16]);
  expect(first.more.artists).toBe(true);
  expect(second.more.artists).toBe(true);
  expect(state.scans).toBe(1);
});

test("the candidate cache is keyed by term and type, not by page", async () => {
  await lookup(1);
  await lookup(8);

  const ranked = state.writes.filter((key) => key.startsWith("search:ranked:v2:"));
  expect(ranked).toHaveLength(1);
  expect(ranked[0]).toEndWith(":artists");
});

test("a cache fill answers before its write finishes", async () => {
  state.stall = true;

  const result = await lookup(1);

  expect(result.artists.map((a) => a.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(state.writes).toContainEqual(expect.stringMatching(/^search:ranked:v2:.*:artists$/));
});

test("a stale entry is served while one replica refreshes it", async () => {
  await lookup(1);
  const key = [...state.json.keys()].find((k) => k.startsWith("search:ranked:v2:"))!;
  const entry = state.json.get(key) as { value: unknown; at: number };
  state.json.set(key, { ...entry, at: 0 });

  const result = await lookup(1);
  await Bun.sleep(1);

  expect(result.artists.map((a) => a.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect((state.json.get(key) as { at: number }).at).toBeGreaterThan(0);
});
