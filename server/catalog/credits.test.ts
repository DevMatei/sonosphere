import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Viewer } from "../http";

const member = {
  id: 7,
  username: "member",
  emailVerifiedAt: 1,
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
} as Viewer;

const state = {
  user: member as Viewer | null,
  actor: member as Viewer | null,
  missing: false,
  wait: 0,
  credits: { items: [{ name: "Someone", role: "producer" }] },
  cache: new Map<string, unknown>(),
  sets: [] as { key: string; value: unknown; ttl: number }[],
  recordingRows: [] as unknown[][],
  queries: [] as { sql: string; params: unknown[] }[],
  calls: [] as string[],
  gate: null as Promise<void> | null,
  fail: null as Error | null,
  items: {
    artist: { id: 3, name: "Artist", mbid: "mbid-artist" },
    album: { id: 5, title: "Album", artist: "Artist", mbid: "mbid-album" },
    track: { id: 9, title: "Track", artist: "Artist" },
  },
};

const db = drizzle(async (sql, params) => {
  state.queries.push({ sql, params });
  return { rows: state.recordingRows };
});

mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: state.user, actor: state.actor }),
  impersonating: (user: Viewer | null, actor: Viewer | null) => !!user && !!actor && user.id !== actor.id,
  tokenOf: () => "",
}));
mock.module("../site/roles", () => ({
  isStaff: (u: Viewer | null) => !!u && !u.banned && (u.isAdmin || u.role === "moderator"),
  isAdmin: (u: Viewer | null) => !!u && !u.banned && u.isAdmin,
}));
mock.module("../site/audit", () => ({ audit: async () => {} }));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => state.wait,
  hitWindows: async () => 0,
  rateWindows: async () => [],
  getJson: async (key: string) => state.cache.get(key) ?? null,
  setJson: async (key: string, value: unknown, ttl: number) => {
    state.sets.push({ key, value, ttl });
    state.cache.set(key, value);
  },
}));
mock.module("../db/client", () => ({ db }));
mock.module("../metadata/sources", () => ({
  Busy: class extends Error {},
  mbCredits: async (kind: string, mbid: string, name: string, title: string) => {
    state.calls.push(`credits:${kind}:${mbid}:${name}:${title}`);
    if (state.gate) await state.gate;
    if (state.fail) throw state.fail;
    return state.credits;
  },
}));

const { HttpError } = await import("../http");

mock.module("./service", () => ({
  requireArtist: async (name: string | null) => {
    state.calls.push(`artist:${name ?? ""}`);
    if (state.missing) throw new HttpError(404, "artistNotFound");
    return state.items.artist;
  },
  requireAlbum: async (artist: string | null, title: string | null) => {
    state.calls.push(`album:${artist ?? ""}:${title ?? ""}`);
    if (state.missing) throw new HttpError(404, "albumNotFound");
    return state.items.album;
  },
  requireTrack: async (artist: string | null, title: string | null) => {
    state.calls.push(`track:${artist ?? ""}:${title ?? ""}`);
    if (state.missing) throw new HttpError(404, "trackNotFound");
    return state.items.track;
  },
}));

const { router } = await import("./credits");

const request = (path: string) => router.handle(new Request(`https://sonosphere.test${path}`));

beforeEach(() => {
  state.user = member;
  state.actor = member;
  state.missing = false;
  state.wait = 0;
  state.credits = { items: [{ name: "Someone", role: "producer" }] };
  state.cache.clear();
  state.sets = [];
  state.recordingRows = [];
  state.queries = [];
  state.calls = [];
  state.gate = null;
  state.fail = null;
});

test("an unknown kind is refused before any lookup", async () => {
  const response = await request("/api/credits?kind=playlist&artist=Artist");

  expect(response.status).toBe(400);
  expect(state.calls).toEqual([]);
});

test("a missing kind is refused", async () => {
  expect((await request("/api/credits?artist=Artist")).status).toBe(400);
  expect(state.calls).toEqual([]);
});

test("artist credits use the artist's MusicBrainz id and are cached for a week", async () => {
  const response = await request("/api/credits?kind=artist&artist=Artist");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(state.credits);
  expect(state.calls).toEqual(["artist:Artist", "credits:artist:mbid-artist:Artist:"]);
  expect(state.sets).toEqual([{ key: "credits:v2:artist:3", value: state.credits, ttl: 7 * 86400 * 1000 }]);
  expect(state.queries).toEqual([]);
});

test("cached credits are served without throttling or a lookup", async () => {
  const cached = { items: [{ name: "Cached", role: "writer" }] };
  state.cache.set("credits:v2:artist:3", cached);
  state.wait = 30;

  expect(await (await request("/api/credits?kind=artist&artist=Artist")).json()).toEqual(cached);
  expect(state.calls).toEqual(["artist:Artist"]);
  expect(state.sets).toEqual([]);
});

test("album credits pass the artist and album title", async () => {
  const response = await request("/api/credits?kind=album&artist=Artist&title=Album");

  expect(await response.json()).toEqual(state.credits);
  expect(state.calls).toEqual(["album:Artist:Album", "credits:album:mbid-album:Artist:Album"]);
  expect(state.sets[0]!.key).toBe("credits:v2:album:5");
});

test("empty credits are cached for only an hour", async () => {
  state.credits = { items: [] };

  await request("/api/credits?kind=artist&artist=Artist");

  expect(state.sets[0]!.ttl).toBe(3600 * 1000);
});

test("track credits use the recording id attached to the track", async () => {
  state.recordingRows = [["mbid-recording", 9]];

  const response = await request("/api/credits?kind=track&artist=Artist&title=Track");

  expect(await response.json()).toEqual(state.credits);
  expect(state.calls).toEqual(["track:Artist:Track", "credits:track:mbid-recording:Artist:Track"]);
  expect(state.queries[0]!.sql).toContain('from "recording_mbids"');
  expect(state.queries[0]!.params).toEqual([9, 1]);
});

test("a track without a recording id asks for credits by name", async () => {
  await request("/api/credits?kind=track&artist=Artist&title=Track");

  expect(state.calls).toEqual(["track:Artist:Track", "credits:track::Artist:Track"]);
});

test("two requests for the same item share one MusicBrainz lookup", async () => {
  let release!: () => void;
  state.gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  const first = request("/api/credits?kind=artist&artist=Artist");
  await Bun.sleep(1);
  const second = request("/api/credits?kind=artist&artist=Artist");
  await Bun.sleep(1);
  release();

  expect(await (await first).json()).toEqual(state.credits);
  expect(await (await second).json()).toEqual(state.credits);
  expect(state.calls.filter((call) => call.startsWith("credits:"))).toHaveLength(1);
  expect(state.sets).toHaveLength(1);
});

test("a rate limit stops the lookup", async () => {
  state.wait = 5;

  const response = await request("/api/credits?kind=artist&artist=Artist");

  expect(response.status).toBe(429);
  expect(response.headers.get("Retry-After")).toBe("5");
  expect(state.calls).toEqual(["artist:Artist"]);
  expect(state.sets).toEqual([]);
});

test("an unknown item is reported without asking MusicBrainz", async () => {
  state.missing = true;

  const response = await request("/api/credits?kind=album&artist=Artist&title=Album");

  expect(response.status).toBe(404);
  expect(state.calls).toEqual(["album:Artist:Album"]);
  expect(state.sets).toEqual([]);
});

test("a busy MusicBrainz leaves a song page without credits", async () => {
  const { Busy } = await import("../metadata/sources");
  state.fail = new Busy("mb");

  const response = await request("/api/credits?kind=artist&artist=Artist");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ items: [], source: null });
  expect(state.sets).toEqual([{ key: "credits:v2:artist:3", value: { items: [], source: null }, ttl: 60_000 }]);
});

test("a failed lookup is not kept pending and can be retried", async () => {
  state.fail = new Error("MusicBrainz down");
  const logged = console.error;
  console.error = () => {};
  try {
    expect((await request("/api/credits?kind=artist&artist=Artist")).status).toBe(500);
  } finally {
    console.error = logged;
  }

  state.fail = null;
  state.calls = [];
  expect((await request("/api/credits?kind=artist&artist=Artist")).status).toBe(200);
  expect(state.calls.filter((call) => call.startsWith("credits:"))).toHaveLength(1);
  expect(state.sets).toHaveLength(1);
});
