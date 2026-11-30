import { afterEach, beforeEach, expect, mock, setSystemTime, test } from "bun:test";

const baseUser = {
  id: 7,
  username: "alice",
  banned: false,
  hideRecent: false,
  privateListening: false,
};

const state = {
  user: baseUser as typeof baseUser | null,
  journals: [] as { id: number; title: string; body: string; createdAt: number }[],
  plays: [] as { id: number; artist: string; title: string; album: string | null; playedAt: number }[],
  charts: {} as Record<string, { items: Record<string, unknown>[]; total: number }>,
  calls: [] as string[],
};

mock.module("../db/client", () => ({ db: {}, transact: async <T>(fn: (tx: object) => Promise<T>) => fn({}) }));
mock.module("../mail", () => ({ SITE_URL: "https://sonosphere.test" }));
mock.module("../users/service", () => ({
  requireVisibleUser: async (name: string | null) => {
    state.calls.push(`user:${name}`);
    if (!state.user || name?.toLowerCase() !== state.user.username.toLowerCase()) throw new Error("missing user");
    return state.user;
  },
  canSee: (u: typeof baseUser) => !u.hideRecent && !u.privateListening,
  canSeeCharts: (u: typeof baseUser) => !u.privateListening,
}));
mock.module("../journals/repo", () => ({
  journalsOf: async (userId: number, limit: number, offset: number) => {
    state.calls.push(`journals:${userId}:${limit}:${offset}`);
    return state.journals;
  },
}));
mock.module("../listening/repo", () => ({
  recentForFeed: async (scope: { userId: number }, limit: number) => {
    state.calls.push(`recent:${scope.userId}:${limit}`);
    return state.plays;
  },
  top: async (kind: string, scope: { userId: number }, limit: number) => {
    state.calls.push(`top:${kind}:${scope.userId}:${limit}`);
    return state.charts[kind] ?? { items: [], total: 0 };
  },
}));

const { router } = await import("./routes");

function request(path: string, headers?: Record<string, string>, base = "https://sonosphere.test") {
  return router.handle(new Request(`${base}${path}`, { headers }));
}

let clock = Date.UTC(2026, 0, 1);

beforeEach(() => {
  clock += 10 * 60_000;
  setSystemTime(new Date(clock));
  state.user = baseUser;
  state.journals = [];
  state.plays = [];
  state.charts = {};
  state.calls = [];
});

afterEach(() => setSystemTime());

test("an unknown feed kind is not found", async () => {
  const response = await request("/api/feeds/alice/shouts");
  expect(response.status).toBe(404);
  expect(state.calls).toEqual([]);
});

test("journal posts become RSS items", async () => {
  state.journals = [
    { id: 5, title: "A & B", body: "Words <here>", createdAt: 1_700_000_000 },
    { id: 4, title: "Older", body: "Earlier words", createdAt: 1_690_000_000 },
  ];

  const response = await request("/api/feeds/alice/journal");
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe("application/rss+xml; charset=utf-8");
  expect(response.headers.get("Cache-Control")).toBe("no-cache");
  const body = await response.text();
  expect(body).toContain("<title>Sonosphere / alice / Journal</title>");
  expect(body).toContain("<link>https://sonosphere.test/user/alice/journal</link>");
  expect(body).toContain("<title>A &amp; B</title>");
  expect(body).toContain("<description>Words &lt;here&gt;</description>");
  expect(body).toContain("https://sonosphere.test/user/alice/journal/5");
  expect(body).toContain(new Date(1_700_000_000_000).toUTCString());
  expect(state.calls).toEqual(["user:alice", "journals:7:30:0"]);
});

test("journal feed descriptions are truncated to an excerpt", async () => {
  const long = "word ".repeat(100).trim();
  state.journals = [{ id: 6, title: "Long post", body: long, createdAt: 1_700_000_000 }];

  const body = await (await request("/api/feeds/alice/journal")).text();
  expect(body).not.toContain(long);
  expect(body).toContain("<description>word ");
  expect(body).toContain("…</description>");
  expect(body.match(/…<\/description>/g)).toHaveLength(1);
});

test("recent plays are linked back to their scrobble anchors", async () => {
  state.plays = [{ id: 42, artist: "Glass Harbor", title: "Echoes", album: "Tides", playedAt: 1_700_000_000 }];

  const response = await request("/api/feeds/alice/recent");
  expect(response.status).toBe(200);
  const body = await response.text();
  expect(body).toContain("<title>Sonosphere / alice / Recent tracks</title>");
  expect(body).toContain("<title>Glass Harbor - Echoes</title>");
  expect(body).toContain("<description>Tides</description>");
  expect(body).toContain('<guid isPermaLink="false">sonosphere:scrobble:42</guid>');
  expect(body).toContain("https://sonosphere.test/user/alice/library#scrobble-42");
  expect(state.calls).toEqual(["user:alice", "recent:7:50"]);
});

test("recent feeds without an album repeat the track", async () => {
  state.user = { ...baseUser, id: 71, username: "noalbum" };
  state.plays = [{ id: 43, artist: "Glass Harbor", title: "Echoes", album: null, playedAt: 1_700_000_000 }];

  const body = await (await request("/api/feeds/noalbum/recent")).text();
  expect(body).toContain("<description>Glass Harbor - Echoes</description>");
});

test("private recent listening is refused", async () => {
  for (const patch of [{ privateListening: true }, { hideRecent: true }]) {
    state.user = { ...baseUser, id: 70 + Number(patch.hideRecent ?? 0), username: "private", ...patch };
    const response = await request("/api/feeds/private/recent");
    expect(response.status).toBe(403);
  }
  expect(state.calls).toEqual(["user:private", "user:private"]);
});

test("artist, album and track charts are ranked and linked", async () => {
  state.charts = {
    artists: {
      items: [
        { name: "Glass Harbor", playcount: 12 },
        { name: "Tide & Co", playcount: 3 },
      ],
      total: 2,
    },
    albums: { items: [{ artist: "Glass Harbor", title: "Tides", playcount: 9 }], total: 1 },
    tracks: { items: [{ artist: "Glass Harbor", title: "Echoes", playcount: 7 }], total: 1 },
  };

  const artists = await (await request("/api/feeds/alice/artists?period=1month")).text();
  expect(artists).toContain("<title>1. Glass Harbor</title>");
  expect(artists).toContain("<description>12</description>");
  expect(artists).toContain("https://sonosphere.test/music/Glass+Harbor</link>");
  expect(artists).toContain("<title>2. Tide &amp; Co</title>");
  expect(artists).toContain("/user/alice/library/artists?period=1month");

  const albums = await (await request("/api/feeds/alice/albums")).text();
  expect(albums).toContain("<title>1. Glass Harbor - Tides</title>");
  expect(albums).toContain("https://sonosphere.test/music/Glass+Harbor/Tides");

  const tracks = await (await request("/api/feeds/alice/tracks?period=nonsense")).text();
  expect(tracks).toContain("<title>1. Glass Harbor - Echoes</title>");
  expect(tracks).toContain("https://sonosphere.test/music/Glass+Harbor/_/Echoes");
  expect(tracks).toContain("/user/alice/library/tracks?period=7day");

  expect(state.calls).toContain("top:artists:7:50");
  expect(state.calls).toContain("top:albums:7:50");
  expect(state.calls).toContain("top:tracks:7:50");
});

test("hidden feeds follow the listening visibility rules", async () => {
  state.user = { ...baseUser, username: "hidden", hideRecent: true };
  expect((await request("/api/feeds/hidden/artists")).status).toBe(200);
  expect((await request("/api/feeds/hidden/recent")).status).toBe(403);

  state.user = { ...baseUser, username: "private", privateListening: true };
  expect((await request("/api/feeds/private/artists")).status).toBe(403);
  expect((await request("/api/feeds/private/recent")).status).toBe(403);
});

test("a repeated chart request is served from memory with a matching ETag", async () => {
  const user = { ...baseUser, id: 99, username: "cached" };
  state.user = user;
  state.charts = { tracks: { items: [{ artist: "A", title: "B", playcount: 1 }], total: 1 } };

  const first = await request("/api/feeds/cached/tracks");
  const etag = first.headers.get("ETag");
  expect(etag).toStartWith('"');
  expect(state.calls.filter((call) => call.startsWith("top:"))).toHaveLength(1);

  const second = await request("/api/feeds/cached/tracks", { "if-none-match": etag! });
  expect(second.status).toBe(304);
  expect(await second.text()).toBe("");
  expect(state.calls.filter((call) => call.startsWith("top:"))).toHaveLength(1);
  expect(state.calls.filter((call) => call.startsWith("user:"))).toHaveLength(2);

  const changed = await request("/api/feeds/cached/tracks", { "if-none-match": '"other"' });
  expect(changed.status).toBe(200);
  expect(state.calls.filter((call) => call.startsWith("top:"))).toHaveLength(1);
});

test("a fresh feed body is served while its visibility is rechecked", async () => {
  state.user = { ...baseUser, id: 98, username: "warm" };
  state.charts = { tracks: { items: [{ artist: "A", title: "B", playcount: 1 }], total: 1 } };

  expect((await request("/api/feeds/warm/tracks")).status).toBe(200);
  state.calls = [];

  const response = await request("/api/feeds/warm/tracks");
  expect(response.status).toBe(200);
  expect(state.calls).toEqual(["user:warm"]);
  expect(await response.text()).toContain("<title>1. A - B</title>");
});

test("feed cache keys use the normalised username", async () => {
  state.user = { ...baseUser, id: 97, username: "Mixed" };
  state.charts = { tracks: { items: [{ artist: "A", title: "B", playcount: 1 }], total: 1 } };

  expect((await request("/api/feeds/Mixed/tracks")).status).toBe(200);
  state.calls = [];

  const response = await request("/api/feeds/MIXED/tracks");
  expect(response.status).toBe(200);
  expect(state.calls).toEqual(["user:MIXED"]);
  expect(await response.text()).toContain("<title>Sonosphere / Mixed / Top tracks</title>");
});

test("feed cache is shared across hosts and tracking queries", async () => {
  state.user = { ...baseUser, id: 95, username: "shared" };
  state.charts = { tracks: { items: [{ artist: "A", title: "B", playcount: 1 }], total: 1 } };

  const first = await request("/api/feeds/shared/tracks");
  const etag = first.headers.get("ETag");
  state.calls = [];

  const second = await request("/api/feeds/shared/tracks?utm_source=rss", undefined, "https://mirror.test");
  expect(second.status).toBe(200);
  expect(second.headers.get("ETag")).not.toBe(etag);
  expect(state.calls).toEqual(["user:shared"]);
  expect(await second.text()).toContain(
    '<atom:link href="https://sonosphere.test/api/feeds/shared/tracks?utm_source=rss" rel="self" type="application/rss+xml"/>'
  );
});

test("cached feeds revalidate visibility on every request", async () => {
  const user = { ...baseUser, id: 96, username: "later" };
  state.user = user;
  state.charts = { tracks: { items: [{ artist: "A", title: "B", playcount: 1 }], total: 1 } };

  expect((await request("/api/feeds/later/tracks")).status).toBe(200);
  state.user = { ...user, privateListening: true };
  state.calls = [];

  expect((await request("/api/feeds/later/tracks")).status).toBe(403);
  expect(state.calls).toEqual(["user:later"]);
});
