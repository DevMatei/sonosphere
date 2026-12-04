import { beforeEach, expect, mock, test } from "bun:test";
import { now } from "../util";

const app = { id: 3, name: "Player", secret: "app-secret" };
const baseUser = {
  id: 7,
  username: "alice",
  realname: "Alice",
  country: "DE",
  imageId: "user-img",
  registeredAt: 100,
  privateListening: false,
  hideRecent: false,
  banned: false,
  suspended: false,
  emailVerifiedAt: 1,
};
const artist = { id: 11, name: "Glass Harbor", imageId: "artist-img" };
const album = { id: 12, title: "Tides", artist: "Glass Harbor", imageId: "album-img" };
const track = {
  id: 13,
  title: "Echoes",
  artist: "Glass Harbor",
  artistId: 11,
  albumId: 12,
  duration: 245,
  image: null,
};
const tag = { id: 14, name: "shoegaze" };

class FakeHttpError extends Error {
  constructor(
    public status: number,
    public key: string,
    public retryAfter = 0
  ) {
    super(key);
  }
}

const state = {
  app: app as typeof app | null,
  user: { ...baseUser } as typeof baseUser | null,
  sessionUser: 7 as number | null,
  artist: artist as typeof artist | null,
  album: album as typeof album | null,
  track: track as typeof track | null,
  tag: tag as typeof tag | null,
  counts: { playcount: 20, listeners: 5, artists: 5, albums: 2, tracks: 4 },
  top: { items: [] as Record<string, unknown>[], total: 0 },
  recent: { items: [] as Record<string, unknown>[], total: 0 },
  nowPlaying: null as Record<string, unknown> | null,
  loved: [] as Record<string, unknown>[],
  lovedCount: 0,
  friends: [] as Record<string, unknown>[],
  following: 0,
  wiki: null as { content: string; createdAt: number } | null,
  similarArtists: [] as Record<string, unknown>[],
  similarTracks: [] as Record<string, unknown>[],
  releases: { recent: [] as Record<string, unknown>[], upcoming: [] as Record<string, unknown>[] },
  topTags: [] as { name: string; count: number }[],
  chartTags: [] as { name: string; taggings: number; reach: number }[],
  tagArtists: [] as { name: string; image: string | null }[],
  relatedTags: [] as { name: string }[],
  myTags: [] as string[],
  personal: {
    count: 0,
    artists: [] as Record<string, unknown>[],
    albums: [] as Record<string, unknown>[],
    tracks: [] as Record<string, unknown>[],
  },
  artistTagCounts: new Map<number, number>(),
  geoArtists: { items: [] as Record<string, unknown>[], total: 0 },
  geoTracks: { items: [] as Record<string, unknown>[], total: 0 },
  correct: { artist: "", track: "", album: "" } as { artist: string; track: string; album: string } | null,
  artistMbids: new Map<string, string>(),
  albumMbids: new Map<string, string>(),
  cache: new Map<string, unknown>(),
  cacheWrites: [] as { key: string; ttl: number }[],
  password: "right-password",
  factor: 0,
  loginBanned: false,
  bump: 0,
  limited: false,
  calls: [] as string[],
  scrobbleResults: [] as ({ accepted: boolean; reason?: string } | null)[],
  countsCalls: 0,
  cacheLocks: new Set<string>(),
  resolve: { trackId: 13 } as { trackId: number } | null,
  nowSaved: true as boolean | null,
  lovedCalls: [] as { userId: number; trackId: number; loved: boolean }[],
};

function reset() {
  state.app = app;
  state.user = { ...baseUser };
  state.sessionUser = 7;
  state.artist = { ...artist };
  state.album = { ...album };
  state.track = { ...track };
  state.tag = { ...tag };
  state.counts = { playcount: 20, listeners: 5, artists: 5, albums: 2, tracks: 4 };
  state.top = { items: [], total: 0 };
  state.recent = { items: [], total: 0 };
  state.nowPlaying = null;
  state.loved = [];
  state.lovedCount = 0;
  state.friends = [];
  state.following = 0;
  state.wiki = null;
  state.similarArtists = [];
  state.similarTracks = [];
  state.releases = { recent: [], upcoming: [] };
  state.topTags = [];
  state.chartTags = [];
  state.tagArtists = [];
  state.relatedTags = [];
  state.myTags = [];
  state.personal = { count: 0, artists: [], albums: [], tracks: [] };
  state.artistTagCounts = new Map();
  state.geoArtists = { items: [], total: 0 };
  state.geoTracks = { items: [], total: 0 };
  state.correct = null;
  state.artistMbids = new Map();
  state.albumMbids = new Map();
  state.cache = new Map();
  state.cacheWrites = [];
  state.password = "right-password";
  state.factor = 0;
  state.loginBanned = false;
  state.bump = 0;
  state.limited = false;
  state.calls = [];
  state.scrobbleResults = [];
  state.countsCalls = 0;
  state.cacheLocks = new Set();
  state.resolve = { trackId: 13 };
  state.nowSaved = true;
  state.lovedCalls = [];
}

mock.module("../catalog/repo", () => ({
  findArtist: async (name: string) => {
    state.calls.push(`findArtist:${name}`);
    return state.artist?.name.toLowerCase() === name.toLowerCase() ? state.artist : null;
  },
  findAlbum: async (artistName: string, title: string) => {
    state.calls.push(`findAlbum:${artistName}:${title}`);
    return state.album &&
      state.album.artist.toLowerCase() === artistName.toLowerCase() &&
      state.album.title.toLowerCase() === title.toLowerCase()
      ? state.album
      : null;
  },
  findTrack: async (artistName: string, title: string) => {
    state.calls.push(`findTrack:${artistName}:${title}`);
    return state.track &&
      state.track.artist.toLowerCase() === artistName.toLowerCase() &&
      state.track.title.toLowerCase() === title.toLowerCase()
      ? state.track
      : null;
  },
  findTag: async (name: string) => {
    state.calls.push(`findTag:${name}`);
    return state.tag?.name.toLowerCase() === name.toLowerCase() ? state.tag : null;
  },
  findItem: async (type: string, id: number) => {
    state.calls.push(`findItem:${type}:${id}`);
    return type === "album" && state.album?.id === id ? state.album : null;
  },
  hasLoved: async (userId: number, trackId: number) => {
    state.calls.push(`hasLoved:${userId}:${trackId}`);
    return true;
  },
}));
mock.module("../corrections/service", () => ({
  correct: (artistName: string, title: string, albumName = "") =>
    state.correct ?? { artist: artistName, track: title, album: albumName },
  mbidOfArtist: (name: string) => state.artistMbids.get(name.toLowerCase()) ?? "",
  mbidOfAlbum: (artistName: string, title: string) =>
    state.albumMbids.get(`${artistName}:${title}`.toLowerCase()) ?? "",
}));
mock.module("../listening/repo", () => ({
  counts: async () => {
    state.countsCalls++;
    return state.counts;
  },
  top: async (kind: string) => {
    state.calls.push(`top:${kind}`);
    return state.top;
  },
  recentWithArt: async () => {
    state.calls.push("recent");
    return state.recent;
  },
  nowPlaying: async () => state.nowPlaying,
  setLoved: async (userId: number, trackId: number, loved: boolean) => {
    state.lovedCalls.push({ userId, trackId, loved });
  },
}));
mock.module("../listening/service", () => ({
  resolve: async () => state.resolve,
  scrobbleMany: async (userId: number, inputs: Record<string, unknown>[]) => {
    state.calls.push(`scrobbleMany:${userId}:${inputs.length}`);
    return state.scrobbleResults;
  },
  setNowPlaying: async () => state.nowSaved,
}));
mock.module("../recommend/service", () => ({
  similarArtists: async () => state.similarArtists,
  similarTracks: async () => state.similarTracks,
  feedback: async () => ({ gone: new Set(), albums: new Set() }),
}));
mock.module("../releases/service", () => ({
  newReleases: async (userId: number) => {
    state.calls.push(`newReleases:${userId}`);
    return state.releases;
  },
}));
mock.module("../metadata/wanted", () => ({
  wantCovers: <T>(rows: T[]) => rows,
}));
mock.module("../guards", () => ({
  confirmed: (u: typeof baseUser) => {
    if (!u.emailVerifiedAt) throw new FakeHttpError(403, "confirmEmailFirst");
    return u;
  },
}));
mock.module("../http", () => ({
  fail: (status: number, key: string) => {
    throw new FakeHttpError(status, key);
  },
  limit: async () => {
    if (state.limited) throw new FakeHttpError(429, "tooManyAttempts");
  },
}));
mock.module("../tags/repo", () => ({
  topTags: async () => state.topTags,
  myTags: async () => new Set(state.myTags),
  relatedTags: async () => state.relatedTags,
  addTags: async (userId: number, type: string, id: number, names: string[]) => {
    state.calls.push(`addTags:${userId}:${type}:${id}:${names.join("|")}`);
  },
  removeTag: async (userId: number, type: string, id: number, name: string) => {
    state.calls.push(`removeTag:${userId}:${type}:${id}:${name}`);
  },
  taggerCount: async () => 9,
  taggingCount: async () => 12,
}));
mock.module("../tags/service", () => ({
  namesFrom: (value: unknown) =>
    String(value)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
}));
mock.module("../trust/service", () => ({
  limit: async (user: typeof baseUser, key: string, max: number, seconds: number, message: string) => {
    state.calls.push(`trust:${user.id}:${key}:${max}:${seconds}:${message}`);
  },
}));
mock.module("../users/repo", () => ({
  findById: async (id: number) => (state.user?.id === id ? state.user : null),
  findByName: async (name: string) =>
    state.user && state.user.username.toLowerCase() === name.toLowerCase() ? state.user : null,
  followingCount: async () => state.following,
  lovedCount: async () => state.lovedCount,
}));
mock.module("../users/service", () => ({
  canSeeCharts: (u: typeof baseUser) => !u.privateListening,
}));
mock.module("../kv", () => ({
  getJson: async (key: string) => state.cache.get(key) ?? null,
  setJson: async (key: string, value: unknown, ttl: number) => {
    state.cache.set(key, value);
    state.cacheWrites.push({ key, ttl });
  },
  exclusive: async (name: string, _ttl: number, job: () => Promise<unknown>) => {
    if (state.cacheLocks.has(name)) return null;
    state.cacheLocks.add(name);
    try {
      return await job();
    } finally {
      state.cacheLocks.delete(name);
    }
  },
  bump: async () => state.bump,
  trySetJson: async () => true,
}));
mock.module("../presence/service", () => ({
  offerFromApp: async () => false,
}));
mock.module("../auth/service", () => ({
  loginKey: (ip: string, name: string, u: typeof baseUser | null) => `login:${ip}:${name}:${u?.id ?? 0}`,
  passwordMatches: async (_u: typeof baseUser, password: string) => password === state.password,
}));
mock.module("../auth/ips", () => ({
  loginBanned: async () => state.loginBanned,
}));
mock.module("../auth/totp", () => ({
  factorOf: async () => state.factor,
}));
mock.module("../wiki/repo", () => ({
  latestWiki: async () => state.wiki,
}));
mock.module("./repo", () => ({
  appByKey: async (key: string) => (state.app && key === "app-key" ? state.app : null),
  sessionUser: async (key: string) => {
    state.calls.push(`session:${key}`);
    return state.sessionUser && state.user ? { user: state.user, lastUsedAt: now() } : null;
  },
  createSession: async (key: string, appId: number, userId: number) => {
    state.calls.push(`createSession:${appId}:${userId}:${key.length}`);
  },
  createToken: async (token: string, appId: number) => {
    state.calls.push(`createToken:${appId}:${token.length}`);
  },
  findToken: async (token: string) => {
    state.calls.push(`findToken:${token}`);
    if (token === "good-token" || token === "taken") return { userId: 7, createdAt: now() };
    if (token === "unapproved") return { userId: null, createdAt: now() };
    if (token === "expired") return { userId: 7, createdAt: now() - 4000 };
    return null;
  },
  takeToken: async (token: string) => token !== "taken" && token !== "missing-token",
  lovedPage: async () => state.loved,
  friendsPage: async () => state.friends,
  userTopTags: async () => state.topTags,
  searchArtists: async (pattern: string, limit: number, offset: number) => {
    state.calls.push(`searchArtists:${pattern}:${limit}:${offset}`);
    return state.top.items;
  },
  countArtists: async () => state.top.total,
  searchAlbums: async (pattern: string, limit: number, offset: number) => {
    state.calls.push(`searchAlbums:${pattern}:${limit}:${offset}`);
    return state.top.items;
  },
  countAlbums: async () => state.top.total,
  searchTracks: async (pattern: string, artistName: string | null, limit: number, offset: number) => {
    state.calls.push(`searchTracks:${pattern}:${artistName}:${limit}:${offset}`);
    return state.top.items;
  },
  albumTrackList: async () => state.personal.artists,
  tagTopArtists: async (tagId: number, limit: number, offset: number) => {
    state.calls.push(`tagTopArtists:${tagId}:${limit}:${offset}`);
    return state.tagArtists;
  },
  chartTopTags: async () => state.chartTags,
  tagCount: async () => 30,
  userArtistTagCounts: async (userId: number, limit: number, offset: number) => {
    state.calls.push(`userArtistTagCounts:${userId}:${limit}:${offset}`);
    return state.artistTagCounts;
  },
  personalTagCount: async () => state.personal.count,
  personalTagArtists: async () => state.personal.artists,
  personalTagAlbums: async () => state.personal.albums,
  personalTagTracks: async () => state.personal.tracks,
  geoTopArtists: async (code: string, limit: number, offset: number) => {
    state.calls.push(`geoArtists:${code}:${limit}:${offset}`);
    return state.geoArtists;
  },
  geoTopTracks: async (code: string, limit: number, offset: number) => {
    state.calls.push(`geoTracks:${code}:${limit}:${offset}`);
    return state.geoTracks;
  },
}));

function signature(params: Record<string, unknown>) {
  const base = Object.keys(params)
    .filter((k) => !["format", "callback", "api_sig"].includes(k))
    .sort()
    .map((k) => k + String(params[k]))
    .join("");
  return new Bun.CryptoHasher("md5").update(base + app.secret).digest("hex");
}

function api(params: Record<string, unknown>, sign = false, ip = "203.0.113.5") {
  const p = { ...params };
  if (sign) p.api_sig = signature(p);
  return call(p, "https://sonosphere.test", ip);
}

mock.module("../presence/service", () => ({
  offerFromApp: async (token: string, discordId: string) => {
    state.calls.push(`presence:${token}:${discordId}`);
    return true;
  },
}));

function writeParams(method: string, extra: Record<string, unknown> = {}) {
  return { method, api_key: "app-key", sk: "session-key", ...extra };
}

mock.module("../access/service", () => ({
  accessFor: async () => ({
    owner: false,
    permissions: deniedAccess ? [] : ["listening.write", "tags.manage"],
    roles: [],
  }),
}));
let deniedAccess = false;
const { ApiError, call, compatMethods, scrobbleInputs } = await import("./service");

test("external scrobbling cannot bypass denied member permissions", async () => {
  deniedAccess = true;
  try {
    await expect(
      api(writeParams("track.scrobble", { artist: "Glass Harbor", track: "Echoes", timestamp: now() - 5 }), true)
    ).rejects.toMatchObject({ code: 6, message: "Permission denied" });
  } finally {
    deniedAccess = false;
  }
});

beforeEach(reset);

test("the method list is sorted and contains every documented method", () => {
  expect(compatMethods).toContain("auth.gettoken");
  expect(compatMethods).toContain("track.scrobble");
  expect(compatMethods).toContain("user.getweeklychartlist");
  expect([...compatMethods].sort()).toEqual(compatMethods);
});

test("an unknown method is refused", async () => {
  await expect(api({ method: "nope" })).rejects.toMatchObject({ code: 3 });
  await expect(api({ method: "toString" })).rejects.toMatchObject({ code: 3 });
});

test("auth.gettoken requires a valid application and signature", async () => {
  await expect(api({ method: "auth.gettoken" })).rejects.toMatchObject({ code: 10 });
  await expect(api({ method: "auth.gettoken", api_key: "other" }, true)).rejects.toMatchObject({ code: 10 });

  await expect(api({ method: "auth.gettoken", api_key: "app-key", api_sig: "nope" })).rejects.toMatchObject({
    code: 13,
  });
  await expect(api({ method: "auth.gettoken", api_key: "app-key" }, true)).resolves.toMatchObject({
    token: expect.stringMatching(/^[0-9a-f]{32}$/),
  });
  expect(state.calls.some((call) => call.startsWith("createToken:3:32"))).toBe(true);
});

test("auth.gettoken attaches a valid Discord ID only to a signed app token", async () => {
  const params = { method: "auth.gettoken", api_key: "app-key", presence_discord_id: "123456789012345678" };
  await expect(api(params)).rejects.toMatchObject({ code: 13 });
  const invalid = await api({ ...params, presence_discord_id: "not-an-id" }, true);
  expect(invalid.discord_presence).toBeUndefined();
  expect(state.calls.filter((call) => call.startsWith("presence:"))).toEqual([]);

  const offer = await api(params, true);
  expect(offer.discord_presence).toBe(true);
  expect(state.calls).toContain(`presence:${offer.token}:${params.presence_discord_id}`);
});

test("a formatted parameter does not invalidate the signature", async () => {
  const result = await api({ method: "auth.gettoken", api_key: "app-key", format: "json" }, true);
  expect(result.token).toMatch(/^[0-9a-f]{32}$/);
});

test("auth.getsession exchanges an approved token once", async () => {
  const result = await api({ method: "auth.getsession", api_key: "app-key", token: "good-token" }, true);
  expect(result).toEqual({ session: { name: "alice", key: expect.stringMatching(/^[0-9a-f]{32}$/), subscriber: 0 } });
  expect(state.calls).toContain("createSession:3:7:32");

  await expect(api({ method: "auth.getsession", api_key: "app-key", token: "missing" }, true)).rejects.toMatchObject({
    code: 4,
  });
  await expect(api({ method: "auth.getsession", api_key: "app-key", token: "unapproved" }, true)).rejects.toMatchObject(
    { code: 14 }
  );
  await expect(api({ method: "auth.getsession", api_key: "app-key", token: "expired" }, true)).rejects.toMatchObject({
    code: 15,
  });
  await expect(api({ method: "auth.getsession", api_key: "app-key", token: "taken" }, true)).rejects.toMatchObject({
    code: 4,
  });
});

test("auth.getmobilesession checks the password, account and two-factor state", async () => {
  const ok = await api(
    { method: "auth.getmobilesession", api_key: "app-key", username: "alice", password: "right-password" },
    true
  );
  expect(ok.session).toMatchObject({ name: "alice", subscriber: 0 });

  await expect(
    api({ method: "auth.getmobilesession", api_key: "app-key", username: "alice", password: "wrong" }, true)
  ).rejects.toMatchObject({ code: 4 });

  state.factor = 1;
  await expect(
    api({ method: "auth.getmobilesession", api_key: "app-key", username: "alice", password: "right-password" }, true)
  ).rejects.toMatchObject({ code: 4 });

  state.factor = 0;
  state.loginBanned = true;
  await expect(
    api({ method: "auth.getmobilesession", api_key: "app-key", username: "alice", password: "right-password" }, true)
  ).rejects.toMatchObject({ code: 4 });

  state.loginBanned = false;
  state.bump = 100;
  await expect(
    api({ method: "auth.getmobilesession", api_key: "app-key", username: "alice", password: "wrong" }, true)
  ).rejects.toMatchObject({ code: 29 });
});

test("user.getinfo reports counts and hides them from other viewers", async () => {
  const result = await api({ method: "user.getinfo", user: "alice" });
  expect(result.user).toMatchObject({
    name: "alice",
    realname: "Alice",
    country: "DE",
    playcount: "20",
    artist_count: "5",
    album_count: "2",
    track_count: "4",
    subscriber: "0",
  });

  state.user = { ...baseUser, privateListening: true };
  const hidden = await api({ method: "user.getinfo", user: "alice" });
  expect(hidden.user).toMatchObject({ playcount: "0", artist_count: "0", album_count: "0", track_count: "0" });

  state.user = { ...baseUser, banned: true };
  await expect(api({ method: "user.getinfo", user: "alice" })).rejects.toMatchObject({ code: 6 });
});

test("user.getrecenttracks includes now playing on the first page only", async () => {
  state.recent = {
    items: [{ title: "Echoes", artist: "Glass Harbor", album: "Tides", image: "img", playedAt: 1_700_000_000 }],
    total: 1,
  };
  state.nowPlaying = { title: "First Light", artist: "Glass Harbor", album: "Tides", image: "img" };

  const first = await api({ method: "user.getrecenttracks", user: "alice", limit: 1, page: 1 });
  const tracks = (first.recenttracks as { track: Record<string, unknown>[] }).track;
  expect(tracks).toHaveLength(2);
  expect(tracks[0]).toMatchObject({ name: "First Light", "@attr": { nowplaying: "true" } });
  expect(tracks[1]).toMatchObject({ name: "Echoes", date: { uts: "1700000000" } });

  const second = await api({ method: "user.getrecenttracks", user: "alice", limit: 1, page: 2, format: "json" });
  expect((second.recenttracks as { track: unknown[] }).track).toHaveLength(1);
});

test("a hidden recent list is empty for everyone else", async () => {
  state.user = { ...baseUser, hideRecent: true };
  state.recent = { items: [{ title: "Echoes", artist: "A", album: null, image: null, playedAt: 1 }], total: 1 };

  const result = await api({ method: "user.getrecenttracks", user: "alice" });
  expect(result.recenttracks).toMatchObject({ track: [], "@attr": { page: "1", perPage: "50", total: "0" } });
});

test("user.gettopartists pages and ranks artists", async () => {
  state.top = { items: [{ id: 11, name: "Glass Harbor", image: "pic", listeners: 4, playcount: 9 }], total: 31 };

  const result = await api({ method: "user.gettopartists", user: "alice", limit: 10, page: 2 });
  const block = result.topartists as { artist: Record<string, unknown>[]; "@attr": Record<string, string> };
  expect(block.artist).toHaveLength(1);
  expect(block.artist[0]).toMatchObject({
    name: "Glass Harbor",
    playcount: "9",
    listeners: "4",
    "@attr": { rank: "11" },
  });
  expect(block["@attr"]).toMatchObject({ user: "alice", page: "2", perPage: "10", totalPages: "4", total: "31" });
});

test("loved tracks and friends are paged with their dates", async () => {
  state.lovedCount = 1;
  state.loved = [{ title: "Echoes", duration: 245, artist: "Glass Harbor", image: "pic", at: 1_700_000_000 }];
  const loved = await api({ method: "user.getlovedtracks", user: "alice" });
  expect((loved.lovedtracks as { track: Record<string, unknown>[] }).track[0]).toMatchObject({
    name: "Echoes",
    date: { uts: "1700000000" },
  });

  state.following = 1;
  state.friends = [{ username: "Bob", realname: "Bob", country: "DE", imageId: "pic", registeredAt: 100 }];
  const friends = await api({ method: "user.getfriends", user: "alice" });
  expect((friends.friends as { user: Record<string, unknown>[] }).user[0]).toMatchObject({
    name: "Bob",
    registered: { unixtime: "100" },
  });
});

test("personal tags return the item type that was asked for", async () => {
  state.personal = {
    count: 1,
    artists: [],
    albums: [],
    tracks: [{ title: "Echoes", artist: "Glass Harbor", image: "pic" }],
  };

  const result = await api({
    method: "user.getpersonaltags",
    user: "alice",
    tag: "shoegaze",
    taggingtype: "track",
  });
  const track = (result.taggings as { tracks: { track: Record<string, unknown>[] } }).tracks.track[0];
  expect(track).toMatchObject({ name: "Echoes", artist: { name: "Glass Harbor" } });

  await expect(
    api({ method: "user.getpersonaltags", user: "alice", tag: "shoegaze", taggingtype: "event" })
  ).rejects.toMatchObject({ code: 6 });
});

test("artist corrections and info use the shared correction tables", async () => {
  expect(await api({ method: "artist.getcorrection", artist: "Glass Harbor" })).toEqual({ corrections: "" });

  state.correct = { artist: "Glass Harbor", track: "", album: "" };
  const corrected = await api({ method: "artist.getcorrection", artist: "glass harbour" });
  expect(corrected.corrections).toMatchObject({ correction: { artist: { name: "Glass Harbor" } } });

  state.artistMbids.set("glass harbor", "mbid-artist");
  state.wiki = { content: "Long words about the harbor", createdAt: 1_700_000_000 };
  state.similarArtists = [{ name: "Tide Pool", image: "pic", match: 0.9 }];
  state.topTags = [{ name: "shoegaze", count: 4 }];

  const info = await api({ method: "artist.getinfo", artist: "Glass Harbor", username: "alice" });
  expect(info.artist).toMatchObject({
    name: "Glass Harbor",
    mbid: "mbid-artist",
    stats: { listeners: "5", playcount: "20", userplaycount: "20" },
    similar: { artist: [{ name: "Tide Pool" }] },
    tags: { tag: [{ name: "shoegaze", count: 4 }] },
    bio: { content: "Long words about the harbor", summary: "Long words about the harbor" },
  });

  await expect(api({ method: "artist.getinfo", artist: "Nobody" })).rejects.toMatchObject({ code: 6 });
});

test("concurrent cold shape reads load the counts once", async () => {
  await Promise.all([
    api({ method: "artist.getinfo", artist: "Glass Harbor" }),
    api({ method: "artist.getinfo", artist: "Glass Harbor" }),
  ]);
  expect(state.countsCalls).toBe(1);
});

test("artist search escapes wildcards and one-letter searches match exactly", async () => {
  state.top = { items: [], total: 0 };

  await api({ method: "artist.search", artist: "%" });
  expect(state.calls).toContain("searchArtists:\\%:50:0");

  await api({ method: "artist.search", artist: "glass" });
  expect(state.calls).toContain("searchArtists:%glass%:50:0");

  await expect(api({ method: "artist.search" })).rejects.toMatchObject({ code: 6 });
  await expect(api({ method: "artist.search", artist: 42 })).rejects.toThrow(TypeError);
});

test("album info includes its ordered tracklist, wiki and tags", async () => {
  state.personal.artists = [
    { title: "First Light", duration: 200, position: 1 },
    { title: "Echoes", duration: 245, position: 2 },
  ];
  state.wiki = { content: "Tides words", createdAt: 1_700_000_000 };
  state.topTags = [{ name: "shoegaze", count: 3 }];

  const result = await api({ method: "album.getinfo", artist: "Glass Harbor", album: "Tides" });
  expect(result.album).toMatchObject({
    name: "Tides",
    artist: "Glass Harbor",
    listeners: "5",
    playcount: "20",
    tracks: {
      track: [
        { name: "First Light", "@attr": { rank: 1 } },
        { name: "Echoes", "@attr": { rank: 2 } },
      ],
    },
    tags: { tag: [{ name: "shoegaze", count: 3 }] },
    wiki: { content: "Tides words" },
  });

  await expect(api({ method: "album.getinfo", artist: "Glass Harbor", album: "Missing" })).rejects.toMatchObject({
    code: 6,
  });
});

test("track info converts the duration to milliseconds and includes user stats", async () => {
  state.wiki = { content: "Echo words", createdAt: 1_700_000_000 };

  const result = await api({ method: "track.getinfo", artist: "Glass Harbor", track: "Echoes", username: "alice" });
  expect(result.track).toMatchObject({
    name: "Echoes",
    duration: "245000",
    artist: { name: "Glass Harbor" },
    album: { title: "Tides" },
    userplaycount: "20",
    userloved: "1",
    wiki: { content: "Echo words" },
  });

  await expect(api({ method: "track.getinfo", artist: "Glass Harbor", track: "Missing" })).rejects.toMatchObject({
    code: 6,
  });
});

test("track search normalizes the optional artist filter", async () => {
  state.top = { items: [{ title: "Echoes", artist: "Glass Harbor", image: "pic", listeners: 4 }], total: 1 };

  const result = await api({ method: "track.search", track: "echoes", artist: "  GLASS   Harbor ", limit: 5 });
  expect(result.results).toMatchObject({ trackmatches: { track: [{ name: "Echoes", artist: "Glass Harbor" }] } });
  expect(state.calls).toContain("searchTracks:%echoes%:glass harbor:5:0");
});

test("tag info, charts and similar tags are shaped", async () => {
  state.wiki = { content: "Tag words", createdAt: 1_700_000_000 };
  expect(await api({ method: "tag.getinfo", tag: "shoegaze" })).toMatchObject({
    tag: { name: "shoegaze", total: 12, reach: 9, wiki: { content: "Tag words" } },
  });

  state.chartTags = [{ name: "shoegaze", taggings: 12, reach: 9 }];
  expect(await api({ method: "tag.gettoptags" })).toMatchObject({
    toptags: { tag: [{ name: "shoegaze", count: "12", reach: "9" }], "@attr": { total: "30" } },
  });

  state.relatedTags = [{ name: "dream pop" }];
  expect(await api({ method: "tag.getsimilar", tag: "shoegaze" })).toMatchObject({
    similartags: { tag: [{ name: "dream pop" }], "@attr": { tag: "shoegaze" } },
  });

  await expect(api({ method: "tag.getinfo", tag: "missing" })).rejects.toMatchObject({ code: 6 });
});

test("tag top artists reuse the resolved tag and its cached page", async () => {
  const name = `slowcore-${Date.now()}`;
  state.tag = { id: 15, name };
  state.tagArtists = [{ name: "Glass Harbor", image: "pic" }];

  const first = await api({ method: "tag.gettopartists", tag: name, limit: 10, page: 2 });
  const second = await api({ method: "tag.gettopartists", tag: name, limit: 10, page: 2 });

  expect(second).toEqual(first);
  expect(state.calls.filter((call) => call === `findTag:${name}`)).toHaveLength(1);
  expect(state.calls.filter((call) => call === "tagTopArtists:15:10:10")).toHaveLength(1);
});

test("tag top tracks and albums cache their chart pages", async () => {
  const name = `chart-${Date.now()}`;
  state.tag = { id: 16, name };

  await api({ method: "tag.gettoptracks", tag: name, limit: 10, page: 2 });
  await api({ method: "tag.gettoptracks", tag: name, limit: 10, page: 2 });
  await api({ method: "tag.gettopalbums", tag: name, limit: 10, page: 2 });
  await api({ method: "tag.gettopalbums", tag: name, limit: 10, page: 2 });

  expect(state.calls.filter((call) => call === "top:tracks")).toHaveLength(1);
  expect(state.calls.filter((call) => call === "top:albums")).toHaveLength(1);
});

test("geo charts validate the country and page in SQL", async () => {
  await expect(api({ method: "geo.gettopartists" })).rejects.toMatchObject({ code: 6 });
  await expect(api({ method: "geo.gettopartists", country: "Nowhere" })).rejects.toMatchObject({ code: 6 });

  state.geoArtists = {
    items: [{ id: 11, name: "Glass Harbor", image: "pic", listeners: 4, playcount: 8 }],
    total: 1,
  };
  const result = await api({ method: "geo.gettopartists", country: "Germany", limit: 10, page: 3 });
  expect(result.topartists).toMatchObject({
    artist: [{ name: "Glass Harbor", playcount: "8", streamable: "0" }],
    "@attr": { country: "Germany", page: "3", perPage: "10", total: "1" },
  });
  expect(state.calls).toContain("geoArtists:DE:10:20");
  expect(state.cacheWrites).toEqual([{ key: "compat:geo-artists:DE:10:20", ttl: 15 * 60_000 }]);
  expect(await api({ method: "geo.gettopartists", country: "Germany", limit: 10, page: 3 })).toEqual(result);
  expect(state.calls.filter((call) => call === "geoArtists:DE:10:20")).toHaveLength(1);
});

test("library.getartists adds the viewer's own tag count", async () => {
  state.top = {
    items: [{ id: 11, name: "Glass Harbor", image: "pic", listeners: 3, playcount: 9 }],
    total: 1,
  };
  state.artistTagCounts = new Map([[11, 6]]);

  const result = await api({ method: "library.getartists", user: "alice", limit: 10, page: 2 });
  expect((result.artists as { artist: Record<string, unknown>[] }).artist[0]).toMatchObject({
    name: "Glass Harbor",
    tagcount: "6",
  });
  expect(state.calls).toContain("userArtistTagCounts:7:10:10");
});

test("scrobble inputs read either one track or an indexed batch", () => {
  expect(scrobbleInputs({ artist: "A", track: "T", timestamp: 1 })).toEqual([
    { artist: "A", track: "T", album: undefined, timestamp: 1, duration: undefined },
  ]);

  expect(
    scrobbleInputs({
      "artist[0]": "A",
      "track[0]": "One",
      "artist[1]": "B",
      "track[1]": "Two",
      "artist[3]": "D",
      "track[3]": "Four",
    })
  ).toEqual([
    { artist: "A", track: "One", album: undefined, timestamp: undefined, duration: undefined },
    { artist: "B", track: "Two", album: undefined, timestamp: undefined, duration: undefined },
    { artist: "D", track: "Four", album: undefined, timestamp: undefined, duration: undefined },
  ]);
});

test("track.scrobble reports accepted and ignored submissions", async () => {
  state.scrobbleResults = [{ accepted: true }, { accepted: false, reason: "tooOld" }, null];

  const result = await api(
    writeParams("track.scrobble", {
      "artist[0]": "Glass Harbor",
      "track[0]": "Echoes",
      "artist[1]": "Glass Harbor",
      "track[1]": "Old",
      "artist[2]": "Glass Harbor",
    }),
    true
  );
  const scrobbles = result.scrobbles as { scrobble: Record<string, unknown>[]; "@attr": Record<string, number> };
  expect(scrobbles["@attr"]).toEqual({ accepted: 1, ignored: 2 });
  expect(scrobbles.scrobble[0]).toMatchObject({
    artist: { "#text": "Glass Harbor", corrected: "0" },
    track: { "#text": "Echoes" },
    ignoredMessage: { code: "0" },
  });
  expect(scrobbles.scrobble[1]!.ignoredMessage).toEqual({ "#text": "tooOld", code: "1" });
  expect(scrobbles.scrobble[2]!.ignoredMessage).toEqual({ "#text": "Artist and track are required", code: "1" });

  await expect(api(writeParams("track.scrobble"), true)).rejects.toMatchObject({ code: 6 });
});

test("now playing, love and unlove require a session and resolved tracks", async () => {
  const playing = await api(writeParams("track.updatenowplaying", { artist: "Glass Harbor", track: "Echoes" }), true);
  expect(playing.nowplaying).toMatchObject({ artist: { "#text": "Glass Harbor" }, track: { "#text": "Echoes" } });

  state.nowSaved = false;
  await expect(
    api(writeParams("track.updatenowplaying", { artist: "Glass Harbor", track: "Echoes" }), true)
  ).rejects.toMatchObject({ code: 6 });

  await api(writeParams("track.love", { artist: "Glass Harbor", track: "Echoes" }), true);
  await api(writeParams("track.unlove", { artist: "Glass Harbor", track: "Echoes" }), true);
  expect(state.lovedCalls).toEqual([
    { userId: 7, trackId: 13, loved: true },
    { userId: 7, trackId: 13, loved: false },
  ]);

  state.resolve = null;
  await expect(api(writeParams("track.love", { artist: "X", track: "Y" }), true)).rejects.toMatchObject({ code: 6 });
});

test("adding tags checks the account and the tag rate limit, removing only needs a session", async () => {
  const added = await api(writeParams("artist.addtags", { artist: "Glass Harbor", tags: "indie, dream pop" }), true);
  expect(added).toEqual({});
  expect(state.calls).toContain("trust:7:tag:7:100:3600:tooManyTagEdits");
  expect(state.calls).toContain("addTags:7:artist:11:indie|dream pop");

  await api(writeParams("track.removetag", { artist: "Glass Harbor", track: "Echoes", tag: "indie" }), true);
  expect(state.calls).toContain("removeTag:7:track:13:indie");

  state.user = { ...baseUser, suspended: true };
  await expect(api(writeParams("artist.addtags", { artist: "Glass Harbor", tags: "x" }), true)).rejects.toMatchObject({
    status: 403,
  });

  state.user = { ...baseUser, emailVerifiedAt: 0 };
  await expect(api(writeParams("artist.addtags", { artist: "Glass Harbor", tags: "x" }), true)).rejects.toMatchObject({
    status: 403,
  });
});

test("tag editors get their own tags in a stable order", async () => {
  state.myTags = ["zzz", "aaa"];

  expect(await api({ method: "artist.gettags", artist: "Glass Harbor", user: "alice" })).toMatchObject({
    tags: { tag: [{ name: "aaa" }, { name: "zzz" }], "@attr": { artist: "Glass Harbor" } },
  });
});

test("weekly chart lists start at the first week and stop before now", async () => {
  const result = await api({ method: "user.getweeklychartlist", user: "alice" });
  const chart = (result.weeklychartlist as { chart: Record<string, string>[] }).chart;
  expect(chart.length).toBeGreaterThan(100);
  expect(chart[0]).toMatchObject({ from: "1108296000", to: String(1108296000 + 7 * 86400) });
  expect(Number(chart.at(-1)!.to)).toBeLessThanOrEqual(now());
});

test("new releases need a signed session and list out-now albums before upcoming ones", async () => {
  await expect(api(writeParams("user.getnewreleases"))).rejects.toMatchObject({ code: 13 });
  state.sessionUser = null;
  await expect(api(writeParams("user.getnewreleases"), true)).rejects.toMatchObject({ code: 9 });
  state.sessionUser = 7;

  state.releases = {
    recent: [
      {
        id: 12,
        title: "Tides",
        artist: "Glass Harbor",
        image: "album-img",
        releaseDate: "2026-11-20",
        releaseType: "Album",
      },
    ],
    upcoming: [
      { id: 15, title: "Undertow", artist: "Glass Harbor", image: null, releaseDate: "2027-01-08", releaseType: null },
    ],
  };
  const result = await api(writeParams("user.getnewreleases"), true);
  const { album, "@attr": attr } = result.newreleases as { album: Record<string, unknown>[]; "@attr": object };
  expect(state.calls).toContain("newReleases:7");
  expect(attr).toEqual({ user: "alice" });
  expect(album).toHaveLength(2);
  expect(album[0]).toMatchObject({
    name: "Tides",
    url: "https://sonosphere.test/music/Glass+Harbor/Tides",
    artist: { name: "Glass Harbor", url: "https://sonosphere.test/music/Glass+Harbor" },
    releasedate: "2026-11-20",
    releasetype: "Album",
    upcoming: "0",
  });
  expect(album[1]).toMatchObject({ name: "Undertow", releasedate: "2027-01-08", releasetype: "", upcoming: "1" });
});

test("the signed session must match the application", async () => {
  state.sessionUser = null;
  await expect(api(writeParams("track.love", { artist: "X", track: "Y" }), true)).rejects.toMatchObject({ code: 9 });

  state.sessionUser = 7;
  state.app = { ...app, secret: "other-secret" };
  await expect(api(writeParams("track.love", { artist: "X", track: "Y" }), true)).rejects.toMatchObject({ code: 13 });
});

test("a malformed JSON-style parameter is not accepted as text", async () => {
  await expect(api({ method: "user.getinfo", user: { evil: true } })).rejects.toThrow(TypeError);
  expect(ApiError).toBeDefined();
});
