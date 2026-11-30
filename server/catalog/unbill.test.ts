import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Tx } from "../db/client";

type Query = { sql: string; params: unknown[] };
type Billing = { artist: string; guests: string[] };

const state = {
  rows: [] as unknown[][],
  queries: [] as Query[],
  events: [] as string[],
  billings: new Map<string, Billing>(),
  billingCalls: [] as string[],
  artists: [] as string[],
  artistIds: new Map<string, number>(),
  merges: [] as { source: number; target: number }[],
  merged: { merged: 3, moved: 4 },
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
mock.module("../admin/catalogue.repo", () => ({
  mergeArtistTx: async (_tx: unknown, source: number, target: number) => {
    state.merges.push({ source, target });
    return state.merged;
  },
}));
mock.module("./billing", () => ({
  billing: async (artist: string) => {
    state.billingCalls.push(artist);
    return state.billings.get(artist) ?? { artist, guests: [] };
  },
}));
mock.module("./repo", () => ({
  getOrCreateArtistTx: async (_tx: unknown, name: string) => {
    state.artists.push(name);
    return state.artistIds.get(name) ?? 20;
  },
}));

mock.module("../../shared/log", () => ({
  logger: () => ({ debug() {}, info() {}, warn() {}, error() {} }),
}));

const { apply, applyAll, plans } = await import("./unbill");

const plan = (
  overrides: Partial<{ id: number; name: string; artist: string; guests: string[]; tracks: number }> = {}
) => ({
  id: 10,
  name: "Joint",
  artist: "Lead",
  guests: ["Guest", "Other"],
  tracks: 2,
  ...overrides,
});

beforeEach(() => {
  state.rows = [];
  state.queries = [];
  state.events = [];
  state.billings = new Map();
  state.billingCalls = [];
  state.artists = [];
  state.artistIds = new Map([
    ["Lead", 20],
    ["Guest", 30],
    ["Other", 31],
  ]);
  state.merges = [];
  state.merged = { merged: 3, moved: 4 };
});

test("plans selects only artists whose credit resolves to a different billing", async () => {
  state.rows = [
    [
      [10, "Toby Fox feat. Camellia", 2],
      [11, "Solo", 5],
      [12, "Joint", 1],
    ],
  ];
  state.billings = new Map([
    ["Toby Fox feat. Camellia", { artist: "Toby Fox", guests: ["Camellia"] }],
    ["Joint", { artist: "Lead", guests: ["Guest"] }],
  ]);

  expect(await plans()).toEqual([
    { id: 10, name: "Toby Fox feat. Camellia", tracks: 2, artist: "Toby Fox", guests: ["Camellia"] },
    { id: 12, name: "Joint", tracks: 1, artist: "Lead", guests: ["Guest"] },
  ]);

  expect(state.billingCalls).toEqual(["Toby Fox feat. Camellia", "Solo", "Joint"]);
  const [query] = state.queries;
  expect(query!.sql).toContain('left join "tracks"');
  expect(query!.sql).toContain("~*");
  expect(query!.sql).toContain("group by");
  expect(query!.sql).toContain("order by");
  expect(query!.params[0]).toContain("feat");
});

test("plans includes a joint artist whose only change is losing a guest", async () => {
  state.rows = [[[10, "Joint", 0]]];
  state.billings = new Map([["Joint", { artist: "Joint", guests: ["Guest"] }]]);

  expect(await plans()).toEqual([{ id: 10, name: "Joint", tracks: 0, artist: "Joint", guests: ["Guest"] }]);
});

test("apply folds the joint artist and credits each guest in order", async () => {
  state.rows = [[["song"], ["other"]], [[11], [12]], [], []];

  expect(await apply(plan())).toEqual({ lead: 20, merged: 3, moved: 4, credited: 2 });

  expect(state.merges).toEqual([{ source: 10, target: 20 }]);
  expect(state.artists).toEqual(["Lead", "Guest", "Other"]);
  const first = state.queries[2]!;
  expect(first.sql).toContain('insert into "track_artists"');
  expect(first.params).toEqual([11, 30, 1, 12, 30, 1]);
  expect(state.queries[3]!.params).toEqual([11, 31, 2, 12, 31, 2]);
  expect(state.events).toEqual(["begin", "commit"]);
});

test("apply skips a guest that is the lead artist", async () => {
  state.artistIds.set("Guest", 20);
  state.rows = [[["song"]], [[11]], []];

  expect(await apply(plan({ guests: ["Guest"] }))).toEqual({
    lead: 20,
    merged: 3,
    moved: 4,
    credited: 1,
  });

  expect(state.queries).toHaveLength(2);
});

test("apply does not credit guests when no track moved", async () => {
  state.rows = [[]];

  expect(await apply(plan({ tracks: 0 }))).toEqual({ lead: 20, merged: 3, moved: 4, credited: 0 });

  expect(state.queries).toHaveLength(1);
  expect(state.artists).toEqual(["Lead", "Guest", "Other"]);
  expect(state.merges).toEqual([{ source: 10, target: 20 }]);
});

test("apply refuses a plan whose lead resolves back to the joint artist", async () => {
  state.artistIds.set("Lead", 10);
  state.rows = [[["song"]]];

  await expect(apply(plan())).rejects.toThrow("the lead artist is the joint one");

  expect(state.merges).toEqual([]);
  expect(state.queries).toHaveLength(1);
  expect(state.events).toEqual(["begin", "rollback"]);
});

test("apply with no guests just folds the artist", async () => {
  state.rows = [[["song"]], [[11]]];

  expect(await apply(plan({ guests: [] }))).toEqual({ lead: 20, merged: 3, moved: 4, credited: 1 });
  expect(state.queries).toHaveLength(2);
  expect(state.artists).toEqual(["Lead"]);
});

test("applyAll runs plans with bounded concurrency and continues after a failure", async () => {
  let active = 0;
  let peak = 0;
  const done: number[] = [];

  await applyAll([plan(), plan({ id: 11 }), plan({ id: 12 })], async (p) => {
    active++;
    peak = Math.max(peak, active);
    await Bun.sleep(5);
    active--;
    if (p.id === 11) throw new Error("boom");
    done.push(p.id);
    return p.id;
  });

  expect(peak).toBe(2);
  expect(done.sort()).toEqual([10, 12]);
});
