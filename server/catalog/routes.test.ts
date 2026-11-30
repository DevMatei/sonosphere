import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";

const member = {
  id: 7,
  username: "member",
  emailVerifiedAt: 1,
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
  showCosmetics: true,
} as Viewer;

const state = {
  user: member as Viewer | null,
  actor: member as Viewer | null,
  artist: { id: 3, name: "Artist" },
  album: { id: 5, title: "Album", artist: "Artist", artistId: 3 },
  track: { id: 9, title: "Track", artist: "Artist", artistId: 3, albumId: 8 } as {
    id: number;
    title: string;
    artist: string;
    artistId: number;
    albumId: number | null;
  },
  artistPage: { id: 3, name: "Artist", trend: [] },
  albumPage: { id: 5, title: "Album", trend: [] },
  trackPage: { id: 9, title: "Track", trend: [] },
  topPage: { items: [{ id: 90 }], total: 25 },
  albums: [{ id: 5, title: "Album" }],
  listeners: [{ id: 7, username: "member", playcount: 3 }],
  similar: [{ id: 11, name: "Near", tags: ["rock"] }],
  links: { appleMusic: "https://music.apple.com/us/album/5?i=9" },
  foundAlbum: { id: 8, title: "Filed album" } as { id: number; title: string } | null,
  wait: 0,
  calls: [] as string[],
};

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
  getJson: async () => null,
  setJson: async () => {},
}));
mock.module("../listening/period", () => ({
  range: (q: URLSearchParams) => {
    state.calls.push(`range:${q.get("from") ?? ""}:${q.get("to") ?? ""}`);
    return [100, 200];
  },
}));
mock.module("../listening/repo", () => ({
  topTracks: async (scope: Record<string, unknown>, limit: number, offset: number) => {
    state.calls.push(`top:${JSON.stringify(scope)}:${limit}:${offset}`);
    return state.topPage;
  },
}));
mock.module("./pages", () => ({
  artistPage: async (row: unknown, viewerId: number | undefined) => {
    state.calls.push(`artist-page:${(row as { id: number }).id}:${viewerId ?? "anon"}`);
    return state.artistPage;
  },
  albumPage: async (row: unknown, viewerId: number) => {
    state.calls.push(`album-page:${(row as { id: number }).id}:${viewerId}`);
    return state.albumPage;
  },
  trackPage: async (row: unknown, viewerId: number) => {
    state.calls.push(`track-page:${(row as { id: number }).id}:${viewerId}`);
    return state.trackPage;
  },
  similarWithTags: async (id: number) => {
    state.calls.push(`similar:${id}`);
    return state.similar;
  },
}));
mock.module("./repo", () => ({
  discography: async (artistId: number, singles: boolean, limit: number, offset: number) => {
    state.calls.push(`discography:${artistId}:${singles}:${limit}:${offset}`);
    return state.albums;
  },
  albumCount: async (artistId: number, singles: boolean) => {
    state.calls.push(`album-count:${artistId}:${singles}`);
    return 30;
  },
  topListeners: async (kind: string, id: number, limit: number) => {
    state.calls.push(`listeners:${kind}:${id}:${limit}`);
    return state.listeners;
  },
  findItem: async (type: string, id: number) => {
    state.calls.push(`find-item:${type}:${id}`);
    return state.foundAlbum;
  },
}));
mock.module("./track-links", () => ({
  resolveTrackLinks: async (song: Record<string, unknown>) => {
    state.calls.push(`links:${JSON.stringify(song)}`);
    return state.links;
  },
}));
mock.module("../metadata/service", () => ({
  artistOrImport: async (name: string, viewer: Viewer | null, lookup: () => Promise<unknown>) => {
    state.calls.push(`artist-import:${name}:${viewer?.id ?? "anon"}`);
    state.calls.push(`lookup:${((await lookup()) as { id: number }).id}`);
    return state.artist;
  },
  albumOrImport: async (artist: string, title: string, viewer: Viewer | null, lookup: () => Promise<unknown>) => {
    state.calls.push(`album-import:${artist}:${title}:${viewer?.id ?? "anon"}`);
    state.calls.push(`lookup:${((await lookup()) as { id: number }).id}`);
    return state.album;
  },
  trackOrImport: async (artist: string, title: string, viewer: Viewer | null, lookup: () => Promise<unknown>) => {
    state.calls.push(`track-import:${artist}:${title}:${viewer?.id ?? "anon"}`);
    state.calls.push(`lookup:${((await lookup()) as { id: number }).id}`);
    return state.track;
  },
  refresh: (viewer: Viewer | null, kind: string, row: { id: number }) => {
    state.calls.push(`refresh:${viewer?.id ?? "anon"}:${kind}:${row.id}`);
  },
}));
mock.module("./service", () => ({
  requireArtist: async (name: string | null) => {
    state.calls.push(`require-artist:${name ?? ""}`);
    return state.artist;
  },
  requireAlbum: async (artist: string | null, title: string | null) => {
    state.calls.push(`require-album:${artist ?? ""}:${title ?? ""}`);
    return state.album;
  },
  requireTrack: async (artist: string | null, title: string | null) => {
    state.calls.push(`require-track:${artist ?? ""}:${title ?? ""}`);
    return state.track;
  },
}));
mock.module("../metadata/wanted", () => ({
  wantBare: (kind: string, rows: unknown[], id: (row: unknown) => number) => {
    state.calls.push(`want:${kind}:${rows.map(id).join(",")}`);
    return rows;
  },
}));

const { router } = await import("./routes");

function request(path: string, headers?: Record<string, string>) {
  return router.handle(new Request(`https://sonosphere.test${path}`, { headers }));
}

beforeEach(() => {
  state.user = member;
  state.actor = member;
  state.foundAlbum = { id: 8, title: "Filed album" };
  state.wait = 0;
  state.calls = [];
});

test("the artist page imports and refreshes by name", async () => {
  const response = await request("/api/artist?name=Artist");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(state.artistPage);
  expect(state.calls).toEqual([
    "artist-import:Artist:7",
    "require-artist:Artist",
    "lookup:3",
    "refresh:7:artist:3",
    "artist-page:3:7",
  ]);
  expect(response.headers.get("Vary")).toBe("Cookie, Authorization");
});

test("an artist page request without a name still asks the importer", async () => {
  await request("/api/artist");

  expect(state.calls[0]).toBe("artist-import::7");
});

test("artist tracks use the requested window and page", async () => {
  const response = await request("/api/artist/tracks?name=Artist&limit=10&page=2");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ...state.topPage, limit: 10, page: 2, offset: 10 });
  expect(state.calls).toEqual([
    "require-artist:Artist",
    "range::",
    `top:${JSON.stringify({ artistId: 3, from: 100, to: 200, viewerId: 7, global: true })}:10:10`,
  ]);
});

test("artist tracks can be filtered to an explicit window", async () => {
  await request("/api/artist/tracks?name=Artist&from=10&to=20");

  expect(state.calls[1]).toBe("range:10:20");
});

test("artist albums default to full releases with a page of up to forty-eight", async () => {
  const response = await request("/api/artist/albums?name=Artist");

  expect(await response.json()).toEqual({ items: state.albums, total: 30, limit: 48, page: 1, offset: 0 });
  expect(state.calls).toEqual([
    "require-artist:Artist",
    "discography:3:false:48:0",
    "album-count:3:false",
    "want:album:5",
  ]);
});

test("artist albums can be paged over singles only", async () => {
  const response = await request("/api/artist/albums?name=Artist&type=singles&limit=5&page=3");

  expect(await response.json()).toEqual({ items: state.albums, total: 30, limit: 5, page: 3, offset: 10 });
  expect(state.calls).toContain("discography:3:true:5:10");
  expect(state.calls).toContain("album-count:3:true");
});

test("similar artists are returned with their tags", async () => {
  const response = await request("/api/artist/similar?name=Artist");

  expect(await response.json()).toEqual({ items: state.similar });
  expect(state.calls).toEqual(["require-artist:Artist", "similar:3"]);
});

test("the artist listener list is capped at fifty", async () => {
  const response = await request("/api/artist/listeners?name=Artist");

  expect(await response.json()).toEqual({ items: state.listeners });
  expect(state.calls).toEqual(["require-artist:Artist", "listeners:artist:3:50"]);
});

test("the album page imports, refreshes and includes the viewer", async () => {
  const response = await request("/api/album?artist=Artist&album=Album");

  expect(await response.json()).toEqual(state.albumPage);
  expect(state.calls).toEqual([
    "album-import:Artist:Album:7",
    "require-album:Artist:Album",
    "lookup:5",
    "refresh:7:album:5",
    "album-page:5:7",
  ]);
});

test("an album page without a viewer is built anonymously", async () => {
  state.user = null;
  state.actor = null;

  await request("/api/album?artist=Artist&album=Album");

  expect(state.calls).toContain("album-page:5:0");
});

test("the track page imports, refreshes and includes the viewer", async () => {
  const response = await request("/api/track?artist=Artist&track=Track");

  expect(await response.json()).toEqual(state.trackPage);
  expect(state.calls).toEqual([
    "track-import:Artist:Track:7",
    "require-track:Artist:Track",
    "lookup:9",
    "refresh:7:track:9",
    "track-page:9:7",
  ]);
});

test("track links include the album the play was filed under", async () => {
  const response = await request("/api/track/links?artist=Artist&track=Track");

  expect(await response.json()).toEqual(state.links);
  expect(state.calls).toContain("require-track:Artist:Track");
  expect(state.calls).toContain("find-item:album:8");
  expect(state.calls).toContain(`links:${JSON.stringify({ ...state.track, album: "Filed album" })}`);
});

test("a track without an album asks for links without one", async () => {
  state.track = { ...state.track, albumId: null };

  await request("/api/track/links?artist=Artist&track=Track");

  expect(state.calls).not.toContain("find-item:album:8");
  expect(state.calls).toContain(`links:${JSON.stringify({ ...state.track, album: undefined })}`);
});

test("track links are rate limited before the track is read", async () => {
  state.wait = 12;

  const response = await request("/api/track/links?artist=Artist&track=Track");

  expect(response.status).toBe(429);
  expect(response.headers.get("Retry-After")).toBe("12");
  expect(state.calls).toEqual([]);
});

test("an anonymous catalog page receives an ETag it can revalidate", async () => {
  state.user = null;
  state.actor = null;

  const first = await request("/api/artist?name=Artist");
  const etag = first.headers.get("etag");
  expect(etag).toBeTruthy();

  const second = await request("/api/artist?name=Artist", { "if-none-match": etag! });
  expect(second.status).toBe(304);
});
