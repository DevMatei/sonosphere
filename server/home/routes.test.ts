import { beforeEach, expect, mock, setSystemTime, test } from "bun:test";
import type { Viewer } from "../http";
import type { FriendPlay } from "../listening/repo";
import type { PublicUser } from "../../shared/users";
import type { Feedback } from "../recommend/service";
import type { DismissedRecommendation } from "../../shared/recommend";

const NOW = 2_000_000_000;
const WEEK = 7 * 86400;
const member = { id: 7, username: "ada", banned: false, suspended: false, role: "user", isAdmin: false } as Viewer;

const state = {
  user: member as Viewer | null,
  actor: member as Viewer | null,
  calls: [] as string[],
  siteTopError: false,
  tops: {
    artists: { items: [] as unknown[], total: 0 },
    albums: { items: [] as unknown[], total: 0 },
    tracks: { items: [] as unknown[], total: 0 },
  },
  tagChart: [] as unknown[],
  usedTagCount: 0,
  upcomingEvents: [] as unknown[],
  popularTags: [] as unknown[],
  listeners: 0,
  countsGate: null as Promise<void> | null,
  openFollowees: [] as PublicUser[],
  friendPlays: new Map<number, FriendPlay>(),
  siteTotals: { scrobbles: 1, users: 2, artists: 3, tracks: 4 },
  friendLoves: [] as unknown[],
  weekTotals: { now: 0, before: 0 },
  leaderboard: {} as Record<string, unknown>,
  leaderPage: {} as Record<string, unknown>,
  firstScrobble: null as number | null,
  feedback: { stamp: "a", tracks: new Set(), albums: new Set(), gone: new Set(), weight: new Map() } as Feedback,
  recommendations: { artists: [] as unknown[], tracks: [] as unknown[] },
  recommendationsGate: null as Promise<void> | null,
  topAlbums: new Map<number, unknown[]>(),
  events: [] as unknown[],
  item: null as { row: Record<string, unknown> } | null,
  itemError: null as Error | null,
  dislikes: [] as unknown[][],
  dismissed: [] as DismissedRecommendation[],
  hit: 0,
  allowed: true,
  kv: new Map<string, unknown>(),
};

mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: state.user, actor: state.actor }),
  impersonating: () => false,
  tokenOf: () => "",
}));
mock.module("../site/roles", () => ({
  isStaff: () => false,
  isAdmin: () => false,
  configAdminIds: async () => [],
}));
mock.module("../site/audit", () => ({ audit: async () => {} }));
mock.module("../kv", () => ({
  attempt: async () => state.allowed,
  hits: async () => state.hit,
  hitWindows: async () => 0,
  rateWindows: async () => [],
  getJson: async (key: string) => state.kv.get(key) ?? null,
  setJson: async (key: string, value: unknown) => {
    state.kv.set(key, value);
  },
}));
mock.module("../util", () => ({ now: () => NOW }));

mock.module("../listening/loved", () => ({
  withLoved: async (rows: { id: number }[], viewerId: number) => {
    state.calls.push(`loved:${viewerId}:${rows.map((row) => row.id).join(",")}`);
    return rows.map((row) => ({ ...row, loved: viewerId === 7 ? 1 : 0 }));
  },
}));

mock.module("../listening/repo", () => ({
  counts: async (scope: unknown) => {
    state.calls.push(`counts:${JSON.stringify(scope)}`);
    if (state.countsGate) await state.countsGate;
    return { listeners: state.listeners, plays: 0 };
  },
  firstScrobble: async (userId: number) => {
    state.calls.push(`first:${userId}`);
    return state.firstScrobble;
  },
  friendPlays: async (ids: number[]) => {
    state.calls.push(`friendPlays:${ids.join(",")}`);
    return state.friendPlays;
  },
  siteTop: async (kind: keyof typeof state.tops, scope: unknown, limit = 50, offset = 0) => {
    state.calls.push(`top:${kind}:${JSON.stringify(scope)}:${limit}:${offset}`);
    if (state.siteTopError) throw new Error("chart query failed");
    return state.tops[kind];
  },
  topAlbumsByArtist: async (ids: number[], limit: number) => {
    state.calls.push(`albumsByArtist:${ids.join(",")}:${limit}`);
    return state.topAlbums;
  },
}));

mock.module("../catalog/service", () => ({
  requireItem: async (kind: string, id: number, allowed: readonly string[]) => {
    state.calls.push(`item:${kind}:${id}:${allowed.join(",")}`);
    if (state.itemError) throw state.itemError;
    return state.item;
  },
}));
mock.module("../recommend/repo", () => ({
  dismissedRecommendations: async (userId: number, limit: number, offset: number) => {
    state.calls.push(`dismissed:${userId}:${limit}:${offset}`);
    return { items: state.dismissed, total: 30 };
  },
  setDislike: async (...args: unknown[]) => {
    state.dislikes.push(args);
  },
}));
mock.module("../recommend/service", () => ({
  feedback: async (userId: number) => {
    state.calls.push(`feedback:${userId}`);
    return state.feedback;
  },
  recommendedArtists: async (userId: number, limit: number) => {
    state.calls.push(`recommendedArtists:${userId}:${limit}`);
    return state.recommendations.artists;
  },
  recommendations: async (userId: number, viewerId: number, artistLimit: number, trackLimit: number, fb: Feedback) => {
    state.calls.push(`recommendations:${userId}:${viewerId}:${artistLimit}:${trackLimit}:${fb.stamp}`);
    if (state.recommendationsGate) await state.recommendationsGate;
    return state.recommendations;
  },
}));
mock.module("../events/repo", () => ({
  listEvents: async (filter: unknown, viewerId: number | undefined, order: string, limit: number) => {
    state.calls.push(`events:${JSON.stringify(filter)}:${viewerId ?? "anon"}:${order}:${limit}`);
    return state.events;
  },
}));
mock.module("../metadata/wanted", () => ({
  wantCovers: <T>(rows: T[]) => rows,
}));
mock.module("./repo", () => ({
  tagChart: async (limit: number, offset: number) => {
    state.calls.push(`tagChart:${limit}:${offset}`);
    return state.tagChart;
  },
  usedTagCount: async () => {
    state.calls.push("usedTagCount");
    return state.usedTagCount;
  },
  upcomingEvents: async (from: number, viewerId: number | undefined, limit: number) => {
    state.calls.push(`upcoming:${from}:${viewerId ?? "anon"}:${limit}`);
    return state.upcomingEvents;
  },
  popularTags: async (limit: number) => {
    state.calls.push(`popularTags:${limit}`);
    return state.popularTags;
  },
  openFollowees: async (userId: number) => {
    state.calls.push(`openFollowees:${userId}`);
    return state.openFollowees;
  },
  siteTotals: async () => {
    state.calls.push("siteTotals");
    return state.siteTotals;
  },
  friendLoves: async (userId: number, limit: number) => {
    state.calls.push(`friendLoves:${userId}:${limit}`);
    return state.friendLoves;
  },
  weekTotals: async (userId: number, since: number, previous: number) => {
    state.calls.push(`weekTotals:${userId}:${since}:${previous}`);
    return state.weekTotals;
  },
  leaderboard: async (period: string) => {
    state.calls.push(`leaderboard:${period}`);
    return state.leaderboard;
  },
  leaderPage: async (board: string, period: string, pg: unknown) => {
    state.calls.push(`leaderPage:${board}:${period}:${JSON.stringify(pg)}`);
    return state.leaderPage;
  },
}));

const { HttpError } = await import("../http");
const { router } = await import("./routes");

const request = (path: string, method = "GET", body?: Record<string, unknown>) =>
  router.handle(
    new Request(`https://sonosphere.test${path}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    })
  );

beforeEach(() => {
  state.user = member;
  state.actor = member;
  state.calls = [];
  state.siteTopError = false;
  state.tops = {
    artists: { items: [], total: 0 },
    albums: { items: [], total: 0 },
    tracks: { items: [], total: 0 },
  };
  state.tagChart = [];
  state.usedTagCount = 0;
  state.upcomingEvents = [];
  state.popularTags = [];
  state.listeners = 0;
  state.countsGate = null;
  state.openFollowees = [];
  state.friendPlays = new Map();
  state.siteTotals = { scrobbles: 1, users: 2, artists: 3, tracks: 4 };
  state.friendLoves = [];
  state.weekTotals = { now: 0, before: 0 };
  state.leaderboard = {};
  state.leaderPage = {};
  state.firstScrobble = null;
  state.feedback = { stamp: "a", tracks: new Set(), albums: new Set(), gone: new Set(), weight: new Map() };
  state.recommendations = { artists: [], tracks: [] };
  state.recommendationsGate = null;
  state.topAlbums = new Map();
  state.events = [];
  state.item = null;
  state.itemError = null;
  state.dislikes = [];
  state.dismissed = [];
  state.hit = 0;
  state.allowed = true;
  state.kv.clear();
});

test("tag charts page through used tags", async () => {
  state.tagChart = [{ name: "rock", count: 10, taggers: 2 }];
  state.usedTagCount = 40;

  const response = await request("/api/charts?kind=tags&limit=5&page=2");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    items: state.tagChart,
    total: 40,
    limit: 5,
    page: 2,
    offset: 5,
  });
  expect(state.calls).toEqual(["tagChart:5:5", "usedTagCount"]);
});

test("artist charts carry the viewer and requested window", async () => {
  state.tops.artists = { items: [{ id: 1, name: "Artist" }], total: 9 };

  const response = await request("/api/charts?kind=artists&from=100&to=200&limit=3&page=2");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ items: state.tops.artists.items, total: 9, limit: 3, page: 2, offset: 3 });
  expect(state.calls).toEqual([`top:artists:${JSON.stringify({ from: 100, to: 200, viewerId: 7 })}:3:3`]);
});

test("an unknown chart kind is refused without a query", async () => {
  const response = await request("/api/charts?kind=playlists");

  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "kind must be artists, albums, tracks or tags" });
  expect(state.calls).toEqual([]);
});

test("overview responses are cached per filters and support conditional requests", async () => {
  state.user = null;
  state.actor = null;
  state.tops.tracks = { items: [{ id: 1 }], total: 1 };
  state.tops.artists = { items: [{ id: 2 }], total: 1 };
  state.tops.albums = { items: [{ id: 3 }], total: 1 };
  state.tagChart = [{ name: "rock", count: 1, taggers: 1 }];
  state.upcomingEvents = [{ id: 4 }];
  state.popularTags = [{ name: "rock", count: 1 }];

  const first = await request("/api/charts/overview?limit=11");
  expect(first.status).toBe(200);
  const body = await first.json();
  expect(body).toEqual({
    tracks: state.tops.tracks.items,
    artists: state.tops.artists.items,
    albums: state.tops.albums.items,
    tags: state.tagChart,
    events: state.upcomingEvents,
    popularTags: state.popularTags,
  });
  const queries = state.calls.length;
  expect(state.calls).toContain(`top:tracks:${JSON.stringify({ from: 0, to: 4102444800 })}:11:0`);
  expect(state.calls).toContain(`top:artists:${JSON.stringify({ from: 0, to: 4102444800 })}:11:0`);
  expect(state.calls).toContain("tagChart:18:0");
  expect(state.calls).not.toContain("popularTags:18");

  const etag = first.headers.get("etag")!;
  const cached = await request("/api/charts/overview?limit=11");
  expect(cached.status).toBe(200);
  expect(await cached.json()).toEqual(body);
  expect(state.calls).toHaveLength(queries);

  const conditional = await router.handle(
    new Request("https://sonosphere.test/api/charts/overview?limit=11", { headers: { "if-none-match": etag } })
  );
  expect(conditional.status).toBe(304);
  expect(state.calls).toHaveLength(queries);
});

test("later overview pages load the popular tag strip separately", async () => {
  state.user = null;
  state.actor = null;
  state.tagChart = [{ name: "rock", count: 5, taggers: 2 }];
  state.popularTags = [{ name: "pop", count: 9 }];

  const response = await request("/api/charts/overview?from=50000&limit=10&page=2");

  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.tags).toEqual(state.tagChart);
  expect(body.popularTags).toEqual(state.popularTags);
  expect(state.calls).toContain("tagChart:10:10");
  expect(state.calls).toContain("popularTags:18");
});

test("signed-in overviews share the anonymous charts and add their own loves", async () => {
  state.user = null;
  state.actor = null;
  state.tops.tracks = { items: [{ id: 1 }], total: 1 };
  state.tops.artists = { items: [{ id: 2 }], total: 1 };
  state.tops.albums = { items: [{ id: 3 }], total: 1 };
  state.upcomingEvents = [{ id: 4 }];

  const anon = await request("/api/charts/overview?from=50000&limit=13");
  const body = await anon.json();
  expect(body.tracks).toEqual([{ id: 1 }]);
  const charts = state.calls.filter((call) => call.startsWith("top:")).length;

  state.user = member;
  state.actor = member;
  const signed = await request("/api/charts/overview?from=50000&limit=13");
  expect(await signed.json()).toEqual({
    ...body,
    tracks: [{ id: 1, loved: 1 }],
    events: state.upcomingEvents,
  });
  expect(state.calls.filter((call) => call.startsWith("top:"))).toHaveLength(charts);
  expect(state.calls).toContain(`upcoming:${NOW}:7:4`);
  expect(state.calls).toContain("loved:7:1");

  state.user = { ...member, id: 8 } as Viewer;
  state.actor = state.user;
  const other = await request("/api/charts/overview?from=50000&limit=13");
  expect((await other.json()).tracks).toEqual([{ id: 1, loved: 0 }]);
  expect(state.calls.filter((call) => call.startsWith("top:"))).toHaveLength(charts);
});

test("a failed overview is not cached and is retried", async () => {
  state.user = null;
  state.actor = null;
  state.siteTopError = true;
  const logged = console.error;
  console.error = () => {};
  try {
    expect((await request("/api/charts/overview?limit=12")).status).toBe(500);
  } finally {
    console.error = logged;
  }

  state.siteTopError = false;
  const retried = await request("/api/charts/overview?limit=12");
  expect(retried.status).toBe(200);
});

test("the overview cache evicts the least recently used entry", async () => {
  state.user = null;
  state.actor = null;
  const call = (n: number) => request(`/api/charts/overview?from=${40_000 + n}&limit=7`);

  for (let i = 0; i < 500; i++) await call(i);
  await call(600);
  await call(1);
  await call(601);

  let before = state.calls.length;
  await call(1);
  expect(state.calls).toHaveLength(before);

  before = state.calls.length;
  await call(2);
  expect(state.calls.length).toBeGreaterThan(before);
});

test("the friends feed puts now-playing listeners first, then recent plays", async () => {
  state.openFollowees = [
    { id: 2, username: "older" },
    { id: 3, username: "playing" },
    { id: 4, username: "silent" },
  ] as PublicUser[];
  state.friendPlays = new Map<number, FriendPlay>([
    [2, { nowPlaying: false, track: { title: "Recent", artist: "A", playedAt: 50 } }],
    [3, { nowPlaying: true, track: { title: "Now", artist: "B" } }],
  ]);

  const response = await request("/api/home/friends");

  expect(response.status).toBe(200);
  const body = (await response.json()) as { items: { user: { id: number }; nowPlaying: boolean }[] };
  expect(body.items.map((item) => [item.user.id, item.nowPlaying])).toEqual([
    [3, true],
    [2, false],
  ]);
  expect(state.calls).toEqual(["openFollowees:7", "friendPlays:2,3,4"]);
});

test("the friends feed returns fresh activity and follow data on each refresh", async () => {
  state.openFollowees = [{ id: 2, username: "older" }] as PublicUser[];
  state.friendPlays = new Map<number, FriendPlay>([
    [2, { nowPlaying: false, track: { title: "Recent", artist: "A", playedAt: 50 } }],
  ]);

  const loadFeed = async () => (await request("/api/home/friends")).json();
  expect(await loadFeed()).toMatchObject({ items: [{ user: { id: 2 }, nowPlaying: false }] });

  state.friendPlays.set(2, { nowPlaying: true, track: { title: "New", artist: "B" } });
  expect(await loadFeed()).toMatchObject({ items: [{ user: { id: 2 }, nowPlaying: true, track: { title: "New" } }] });

  state.openFollowees = [];
  expect(await loadFeed()).toEqual({ items: [] });
});

test("the home page falls back to all time when the week is quiet", async () => {
  state.user = null;
  state.actor = null;
  state.listeners = 2;

  const response = await request("/api/home");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    trendingPeriod: "overall",
    trendingArtists: [],
    trendingTracks: [],
    trendingAlbums: [],
    tags: [],
    events: [],
    stats: state.siteTotals,
  });
  expect(state.calls).toContain(`counts:${JSON.stringify({ from: NOW - WEEK, global: true })}`);
  expect(state.calls).toContain(`top:tracks:${JSON.stringify({ from: undefined, viewerId: undefined })}:10:0`);
  expect(state.calls).not.toContain("friendLoves:7:8");
});

test("the weekly listener count is shared between home requests", async () => {
  state.user = null;
  state.actor = null;
  state.listeners = 2;

  await request("/api/home");
  await request("/api/home");

  expect(state.calls.filter((call) => call.startsWith("counts:"))).toHaveLength(1);
});

test("the home page reads the viewer while the week's listeners are counted", async () => {
  state.listeners = 3;
  state.friendLoves = [{ id: 1 }];
  let open!: () => void;
  state.countsGate = new Promise((resolve) => {
    open = resolve;
  });

  const pending = request("/api/home");
  await Bun.sleep(1);

  expect(state.calls).toContain("friendLoves:7:8");
  expect(state.calls).toContain(`weekTotals:7:${NOW - WEEK}:${NOW - 2 * WEEK}`);

  open();
  const response = await pending;
  expect(response.status).toBe(200);
  expect((await response.json()).week).toEqual(state.weekTotals);
});

test("a busy home page uses the week and adds the viewer's friends", async () => {
  state.listeners = 3;
  state.friendLoves = [{ id: 1 }];

  const response = await request("/api/home");

  expect(response.status).toBe(200);
  const body = (await response.json()) as Record<string, unknown>;
  expect(body).toMatchObject({
    trendingPeriod: "week",
    friendLoves: state.friendLoves,
    week: state.weekTotals,
  });
  expect(state.calls).toContain(`top:artists:${JSON.stringify({ from: NOW - WEEK })}:12:0`);
  expect(state.calls).toContain(`top:tracks:${JSON.stringify({ from: NOW - WEEK, viewerId: 7 })}:10:0`);
  expect(state.calls).toContain(`top:albums:${JSON.stringify({ from: NOW - WEEK })}:6:0`);
  expect(state.calls).toContain(`friendLoves:7:8`);
  expect(state.calls).toContain(`weekTotals:7:${NOW - WEEK}:${NOW - 2 * WEEK}`);
});

test("recommendations pick one undismissed album per shown artist and cache the payload", async () => {
  state.firstScrobble = 10;
  state.feedback = {
    stamp: "feedback-a",
    tracks: new Set([3]),
    albums: new Set([21]),
    gone: new Set(),
    weight: new Map([[1, 2]]),
  };
  state.recommendations = {
    artists: [
      { id: 1, name: "One", reason: { kind: "similar", artists: ["Seed"] } },
      { id: 2, name: "Two" },
    ],
    tracks: [{ id: 5, title: "Track" }],
  };
  state.topAlbums = new Map<number, unknown[]>([
    [1, [{ id: 21 }, { id: 22 }]],
    [2, [{ id: 23 }]],
  ]);
  state.events = [{ id: 9 }];

  const response = await request("/api/recommended");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    artists: state.recommendations.artists,
    tracks: state.recommendations.tracks,
    albums: [
      { id: 22, reason: { kind: "recommendedArtist", artist: "One", reason: { kind: "similar", artists: ["Seed"] } } },
      { id: 23 },
    ],
    events: state.events,
    listened: true,
  });
  expect(state.calls).toContain("feedback:7");
  expect(state.calls).toContain("first:7");
  expect(state.calls).toContain("recommendedArtists:7:30");
  expect(state.calls).toContain("recommendations:7:7:30:30:feedback-a");
  expect(state.calls).toContain("albumsByArtist:1,2:4");
  expect(state.calls).toContain(`events:${JSON.stringify({ from: NOW, fanOf: 7, alsoFanOf: [1, 2] })}:7:asc:20`);

  const before = state.calls.length;
  await request("/api/recommended");
  expect(state.calls.slice(before).filter((call) => call.startsWith("recommendations:"))).toHaveLength(0);

  state.feedback = { ...state.feedback, stamp: "feedback-b" };
  await request("/api/recommended");
  expect(state.calls).toContain("recommendations:7:7:30:30:feedback-b");
  expect(state.calls.filter((call) => call.startsWith("recommendations:7:7:30:30:"))).toHaveLength(2);
});

test("the recommended payload cache evicts the least recently used viewer", async () => {
  state.feedback = { ...state.feedback, stamp: "lru" };
  const load = (id: number) => {
    state.user = { ...member, id } as Viewer;
    state.actor = state.user;
    return request("/api/recommended");
  };
  const loads = () => state.calls.filter((call) => call.startsWith("recommendedArtists:")).length;

  for (let id = 1000; id < 2000; id++) await load(id);
  await load(1000);
  expect(loads()).toBe(1000);

  await load(2000);
  expect(loads()).toBe(1001);
  await load(1000);
  expect(loads()).toBe(1001);
  await load(1001);
  expect(loads()).toBe(1002);

  setSystemTime(new Date(Date.now() + 71_000));
  try {
    await load(1000);
  } finally {
    setSystemTime();
  }
  expect(loads()).toBe(1003);
});

test("recommended events and albums load while tracks are still being picked", async () => {
  state.feedback = { ...state.feedback, stamp: "parallel" };
  state.recommendations = { artists: [{ id: 1, name: "One" }], tracks: [] };
  state.topAlbums = new Map([[1, [{ id: 21 }]]]);
  state.events = [{ id: 9 }];
  let open!: () => void;
  state.recommendationsGate = new Promise((resolve) => {
    open = resolve;
  });

  const pending = request("/api/recommended");
  await Bun.sleep(1);

  expect(state.calls).toContain("recommendedArtists:7:30");
  expect(state.calls).toContain("albumsByArtist:1:4");
  expect(state.calls).toContain(`events:${JSON.stringify({ from: NOW, fanOf: 7, alsoFanOf: [1] })}:7:asc:20`);
  expect(state.calls.some((call) => call.startsWith("recommendations:7:7:30:30:"))).toBe(true);

  open();
  const response = await pending;
  expect(response.status).toBe(200);
});

test("new listeners are told they have not listened yet", async () => {
  state.firstScrobble = null;

  const response = await request("/api/recommended");

  expect(response.status).toBe(200);
  expect((await response.json()).listened).toBe(false);
});

test("dismissing an item records it against its artist", async () => {
  state.item = { row: { id: 10, artistId: 55 } };

  const response = await request("/api/recommended/dismiss", "POST", { kind: "album", id: 10 });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ dismissed: true });
  expect(state.calls).toEqual(["item:album:10:album"]);
  expect(state.dislikes).toEqual([[7, "album", 10, 55]]);
});

test("undoing a dismissal does not require the item to still exist", async () => {
  state.itemError = new HttpError(404, "contentNotFound");
  const response = await request("/api/recommended/dismiss", "POST", { kind: "album", id: 10, dismissed: false });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ dismissed: false });
  expect(state.calls).toEqual([]);
  expect(state.dislikes).toEqual([[7, "album", 10, null]]);
});

test("dismissed recommendations are paginated for the effective viewer", async () => {
  state.actor = { ...member, id: 8 };
  state.dismissed = [{ kind: "album", id: 10, name: null, artist: "Unwound", at: NOW }];

  const response = await request("/api/recommended/dismissed?page=2");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ items: state.dismissed, total: 30, page: 2, limit: 25, offset: 25 });
  expect(state.calls).toEqual(["dismissed:7:25:25"]);
});

test("dismissing rejects unknown kinds, rate limits and missing items", async () => {
  let response = await request("/api/recommended/dismiss", "POST", { kind: "playlist", id: 10 });
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "Invalid item type" });
  expect(state.calls).toEqual([]);

  state.hit = 30;
  response = await request("/api/recommended/dismiss", "POST", { kind: "album", id: 10 });
  expect(response.status).toBe(429);
  expect(await response.json()).toEqual({ error: "You are going a bit fast. Wait a moment and try again." });
  expect(state.calls).toEqual([]);

  state.hit = 0;
  state.itemError = new HttpError(404, "contentNotFound");
  response = await request("/api/recommended/dismiss", "POST", { kind: "album", id: 10 });
  expect(response.status).toBe(404);
});

test("the leaderboard defaults to the week and caches at the edge", async () => {
  state.user = null;
  state.actor = null;
  state.leaderboard = { period: "7day", totals: { seconds: 1, plays: 2, listeners: 3 } };

  const response = await request("/api/leaderboard");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(state.leaderboard);
  expect(state.calls).toEqual(["leaderboard:7day"]);
  const etag = response.headers.get("etag")!;
  expect(etag).toBeTruthy();

  const cached = await router.handle(
    new Request("https://sonosphere.test/api/leaderboard", { headers: { "if-none-match": etag } })
  );
  expect(cached.status).toBe(304);
});

test("leaderboard periods and boards are validated", async () => {
  let response = await request("/api/leaderboard?period=year");
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "period must be 7day, 1month, 12month or overall" });

  response = await request("/api/leaderboard/hours?period=1month&limit=3&page=2");
  expect(response.status).toBe(200);
  expect(state.calls).toContain(`leaderPage:hours:1month:${JSON.stringify({ limit: 3, page: 2, offset: 3 })}`);

  response = await request("/api/leaderboard/fans?limit=500");
  expect(response.status).toBe(200);
  expect(state.calls).toContain(`leaderPage:fans:7day:${JSON.stringify({ limit: 100, page: 1, offset: 0 })}`);

  response = await request("/api/leaderboard/unknown");
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "Not found" });
});

test("private routes need a signed-in listener", async () => {
  state.user = null;
  state.actor = null;

  expect((await request("/api/home/friends")).status).toBe(401);
  expect((await request("/api/recommended")).status).toBe(401);
  expect((await request("/api/recommended/dismissed")).status).toBe(401);
  expect((await request("/api/recommended/dismiss", "POST", { kind: "album", id: 1 })).status).toBe(401);
  expect(state.calls).toEqual([]);
});
