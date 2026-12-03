import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { TopTrack } from "../../shared/listening";
import type { Feedback } from "./service";

const kv = await import("../kv");
const cache = new Map<string, unknown>();
const locks = new Map<string, Promise<unknown>>();

mock.module("../kv", () => ({
  ...kv,
  getJson: async (key: string) => cache.get(key) ?? null,
  setJson: async (key: string, value: unknown) => {
    cache.set(key, value);
  },
  exclusive: async (name: string, _ttl: number, job: () => Promise<unknown>) => {
    if (locks.has(name)) return null;
    const running = job().finally(() => locks.delete(name));
    locks.set(name, running);
    return running;
  },
}));

const tx = drizzle(async () => ({ rows: [] }));
mock.module("../db/client", () => ({
  db: tx,
  transact: async <T>(fn: (connection: typeof tx) => Promise<T>): Promise<T> => fn(tx),
  transactRetry: async <T>(fn: (connection: typeof tx) => Promise<T>): Promise<T> => fn(tx),
  retrySql: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
  databaseUrl: "postgres://test",
}));

const tags = await import("../tags/repo");
const appearance = await import("../users/appearance");
const wanted = await import("../metadata/wanted");
const model = await import("./model");

mock.module("../tags/repo", () => ({ ...tags, topTagNamesByItem: async () => new Map() }));
mock.module("../users/appearance", () => ({ ...appearance, withCosmetics: async <T>(rows: T[]) => rows }));
mock.module("../metadata/wanted", () => ({
  ...wanted,
  wantBare: <T>(_kind: string, rows: T[]) => rows,
  wantCovers: <T>(rows: T[]) => rows,
}));
mock.module("./model", () => ({ ...model, scoresFor: async () => null }));

const state = {
  library: [] as { id: number; name: string; c: number }[],
  recent: [] as { id: number; name: string | null; w: number }[],
  known: [] as { id: number }[],
  neighbours: [] as { id: number; w: number }[],
  neighbourCount: 0,
  neighbourTracks: [] as { id: number; artist: number; w: number }[],
  unplayed: [] as { id: number; artist: number; r: number }[],
  unplayedCalls: [] as { ids: number[]; userId: number; per: number }[],
  trackCards: [] as TopTrack[],
  trackCardCalls: [] as number[][],
  similarity: 0,
  similarityCalls: 0,
  similarityDelay: 0,
  shared: [] as { name: string; image: string | null; weight: number }[],
};

const repo = await import("./repo");

spyOn(repo, "topLibraryArtists").mockImplementation(async () => state.library);
spyOn(repo, "recentWeights").mockImplementation(async () => state.recent);
spyOn(repo, "knownArtists").mockImplementation(async () => state.known);
spyOn(repo, "similarFor").mockImplementation(async (ids) => (ids.includes(1) ? [{ from: 1, id: 2, score: 1 }] : []));
spyOn(repo, "similarAmong").mockImplementation(async () => []);
spyOn(repo, "neighbourArtists").mockImplementation(async () => state.neighbours);
spyOn(repo, "neighbourCount").mockImplementation(async () => state.neighbourCount);
spyOn(repo, "artistCards").mockImplementation(async (ids) =>
  [
    { id: 2, name: "Two", image: null, listeners: 10 },
    { id: 3, name: "Three", image: null, listeners: 10 },
  ].filter((card) => ids.includes(card.id))
);
spyOn(repo, "unplayedTopTracks").mockImplementation(async (ids, userId, per) => {
  state.unplayedCalls.push({ ids, userId, per });
  return state.unplayed;
});
spyOn(repo, "neighbourTracks").mockImplementation(async () => state.neighbourTracks);
spyOn(repo, "trackCards").mockImplementation(async (ids) => {
  state.trackCardCalls.push(ids);
  return state.trackCards.filter((card) => ids.includes(card.id));
});
spyOn(repo, "dislikes").mockImplementation(async () => []);
spyOn(repo, "userSimilarity").mockImplementation(async () => {
  state.similarityCalls++;
  if (state.similarityDelay) await Bun.sleep(state.similarityDelay);
  return state.similarity;
});
spyOn(repo, "sharedArtists").mockImplementation(async () => state.shared);

const service = await import("./service");

afterAll(() => {
  mock.restore();
});

const feedback = (stamp: string): Feedback => ({
  stamp,
  tracks: new Set(),
  albums: new Set(),
  gone: new Set(),
  weight: new Map(),
});

beforeEach(() => {
  cache.clear();
  locks.clear();
  state.library = [{ id: 1, name: "Seed", c: 10 }];
  state.recent = [];
  state.known = [];
  state.neighbours = [];
  state.neighbourCount = 0;
  state.neighbourTracks = [];
  state.unplayed = [];
  state.unplayedCalls = [];
  state.trackCardCalls = [];
  state.trackCards = [];
  state.similarity = 0;
  state.similarityCalls = 0;
  state.similarityDelay = 0;
  state.shared = [];
});

test("recommendations reads unplayed tracks once for the union of recommended and favourite artists", async () => {
  state.neighbours = [{ id: 3, w: 1 }];
  state.neighbourCount = 1;
  state.unplayed = [
    { id: 21, artist: 2, r: 1 },
    { id: 22, artist: 2, r: 2 },
    { id: 23, artist: 2, r: 3 },
    { id: 11, artist: 1, r: 1 },
    { id: 12, artist: 1, r: 2 },
    { id: 13, artist: 1, r: 3 },
  ];

  const out = await service.recommendations(7, 7, 30, 30, feedback("a"));

  expect(out.tracks).toEqual([]);
  expect(state.unplayedCalls).toEqual([{ ids: [2, 3, 1], userId: 7, per: 3 }]);
  expect(state.trackCardCalls).toEqual([[21, 22, 11, 12]]);
});

test("tracks explain their strongest positive contribution, not just their artist's recommendation", async () => {
  state.neighbourCount = 5;
  state.neighbours = [{ id: 3, w: 1 }];
  state.neighbourTracks = [{ id: 22, artist: 2, w: 10 }];
  state.unplayed = [
    { id: 21, artist: 2, r: 1 },
    { id: 22, artist: 2, r: 2 },
    { id: 11, artist: 1, r: 1 },
  ];
  state.trackCards = [21, 22, 11].map((id) => ({
    id,
    title: `Track ${id}`,
    artist: id === 11 ? "Seed" : "Two",
    album: null,
    duration: 0,
    image: null,
    listeners: 0,
    playcount: 0,
    loved: 0,
  }));

  const result = await service.recommendations(7, 7, 30, 30, feedback("a"));

  const similar = { kind: "similar" as const, artists: ["Seed"] };
  expect(result.artists.map(({ reason }) => reason)).toEqual([similar, { kind: "neighbours" }]);
  expect(result.tracks.map(({ id, reason }) => ({ id, reason }))).toEqual([
    { id: 22, reason: { kind: "neighbours" } },
    { id: 21, reason: { kind: "recommendedArtist", artist: "Two", reason: similar } },
    { id: 11, reason: { kind: "familiarArtist", artist: "Seed" } },
  ]);
});

test("taste computes a shared pair once while its cache is refreshed", async () => {
  state.similarity = 0.8;
  state.similarityDelay = 30;
  state.shared = [{ name: "Together", image: null, weight: 4 }];

  const [one, two] = await Promise.all([service.taste(1, 2), service.taste(1, 2)]);

  expect(one).toEqual({ score: 0.8, label: "Very High", artists: state.shared });
  expect(two).toEqual(one);
  expect(state.similarityCalls).toBe(1);
  expect(cache.get("taste:1:2")).toEqual(one);
});
