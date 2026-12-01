import { beforeEach, expect, mock, test } from "bun:test";

const AT = 1_700_000_000;
const WEEK = 604_800;
const SHIFT = 259_200;

const state = {
  artistMbid: "corrected-artist",
  albumMbid: "",
  imageCount: 4,
  stats: { listeners: 12, playcount: 34 },
  viewerStats: { listeners: 2, playcount: 5 },
  seriesWeek: 0,
  seriesCount: 3,
  weekTrack: { id: 90, title: "Week" } as unknown,
  topTrack: { id: 91, title: "Top" } as unknown,
  popular: [{ id: 1, title: "Popular", image: "cover" }] as unknown[],
  singles: [{ id: 2, title: "Single", image: null }] as unknown[],
  latest: { id: 3, title: "Latest" } as unknown,
  other: [{ id: 4, title: "Other", image: null }] as unknown[],
  listeners: [{ id: 7, username: "member", playcount: 20 }] as unknown[],
  events: [{ id: 8, title: "Show" }] as unknown[],
  trackRows: [] as unknown[],
  guests: ["Guest"] as string[],
  trackPlays: 4,
  loved: true,
  loves: 7,
  trackAlbums: [{ id: 5, title: "Album", image: "cover", artist: "Artist" }] as unknown[],
  similar: [{ id: 9, name: "Similar", image: null, score: 1 }] as unknown[],
  tags: [{ name: "rock", count: 2 }] as unknown[],
  myTags: ["mine"] as string[],
  wiki: { body: "wiki" } as unknown,
  similarArtists: [{ id: 11, name: "Near", image: null }] as unknown[],
  similarTracks: [{ id: 12, title: "Similar track" }] as unknown[],
  tagNames: new Map<number, string[]>(),
  cache: new Map<string, unknown>(),
  sets: [] as { key: string; value: unknown; ttl: number }[],
  calls: [] as string[],
  bases: [] as { l: number; p: number }[],
};

mock.module("../corrections/service", () => ({
  mbidOfArtist: (name: string) => {
    state.calls.push(`mbid-artist:${name}`);
    return state.artistMbid;
  },
  mbidOfAlbum: (artist: string, title: string) => {
    state.calls.push(`mbid-album:${artist}:${title}`);
    return state.albumMbid;
  },
}));
mock.module("../images/gallery", () => ({
  count: async (kind: string, id: number) => {
    state.calls.push(`images:${kind}:${id}`);
    return state.imageCount;
  },
}));
mock.module("../kv", () => ({
  getJson: async (key: string) => state.cache.get(key) ?? null,
  setJson: async (key: string, value: unknown, ttl: number) => {
    state.sets.push({ key, value, ttl });
    state.cache.set(key, value);
  },
  exclusive: async <T>(_name: string, _ttl: number, job: () => Promise<T>) => job(),
}));
mock.module("../listening/repo", () => ({
  counts: async (scope: { userId?: number }, knownBase?: { l: number; p: number }) => {
    state.calls.push(`counts:${scope.userId ?? "all"}`);
    if (knownBase) state.bases.push(knownBase);
    return scope.userId ? state.viewerStats : state.stats;
  },
  series: async (scope: { from: number }, bucket: string) => {
    state.calls.push(`series:${bucket}:${scope.from}`);
    return [{ k: String(state.seriesWeek), c: state.seriesCount }];
  },
  topTracks: async (scope: { from?: number; viewerId?: number }, limit: number) => {
    state.calls.push(`top:${scope.from ?? "all"}:${scope.viewerId ?? "anon"}:${limit}`);
    return { items: scope.from === undefined ? [state.topTrack] : [state.weekTrack], total: 1 };
  },
}));
mock.module("../recommend/service", () => ({
  similarArtists: async (id: number, limit: number) => {
    state.calls.push(`similar-artists:${id}:${limit}`);
    return state.similarArtists;
  },
  similarTracks: async (id: number, artistId: number, viewerId: number, limit: number) => {
    state.calls.push(`similar-tracks:${id}:${artistId}:${viewerId}:${limit}`);
    return state.similarTracks;
  },
}));
mock.module("../shouts/repo", () => ({
  catalogShoutCount: async (kind: string, id: number) => {
    state.calls.push(`shouts:${kind}:${id}`);
    return 6;
  },
}));
mock.module("../tags/repo", () => ({
  myTags: async (userId: number | undefined, kind: string, id: number) => {
    state.calls.push(`my-tags:${userId ?? "anon"}:${kind}:${id}`);
    return state.myTags;
  },
  topTagNamesByItem: async (kind: string, ids: number[], limit: number) => {
    state.calls.push(`tag-names:${kind}:${ids.join(",")}:${limit}`);
    return state.tagNames;
  },
  topTags: async (kind: string, id: number, limit: number) => {
    state.calls.push(`tags:${kind}:${id}:${limit}`);
    return state.tags;
  },
}));
mock.module("../util", () => ({ now: () => AT }));
mock.module("../wiki/repo", () => ({
  latestWiki: async (kind: string, id: number) => {
    state.calls.push(`wiki:${kind}:${id}`);
    return state.wiki;
  },
}));
mock.module("../metadata/wanted", () => ({
  wantBare: (kind: string, rows: unknown[], id: (row: unknown) => number) => {
    state.calls.push(`want:${kind}:${rows.map(id).join(",")}`);
    return rows;
  },
}));
mock.module("./repo", () => ({
  topListeners: async (kind: string, id: number, limit: number) => {
    state.calls.push(`listeners:${kind}:${id}:${limit}`);
    return state.listeners;
  },
  popularAlbums: async (artistId: number, singles: boolean, limit: number) => {
    state.calls.push(`popular:${artistId}:${singles}:${limit}`);
    return singles ? state.singles : state.popular;
  },
  albumAggregates: (artistId: number) => {
    state.calls.push(`album-aggregates:${artistId}`);
    return { totals: {}, sizes: {} };
  },
  latestAlbum: async (artistId: number, artist: string) => {
    state.calls.push(`latest:${artistId}:${artist}`);
    return state.latest;
  },
  albumCount: async (artistId: number, singles: boolean) => {
    state.calls.push(`album-count:${artistId}:${singles}`);
    return singles ? 2 : 9;
  },
  trackCount: async (artistId: number) => {
    state.calls.push(`track-count:${artistId}`);
    return 20;
  },
  eventsWithArtist: async (artistId: number, after: number, viewerId: number, limit: number) => {
    state.calls.push(`events:${artistId}:${after}:${viewerId}:${limit}`);
    return state.events;
  },
  trackList: async (albumId: number, viewerId: number) => {
    state.calls.push(`track-list:${albumId}:${viewerId}`);
    return state.trackRows;
  },
  otherAlbums: async (artistId: number, except: number, limit: number, artist: string) => {
    state.calls.push(`other:${artistId}:${except}:${limit}:${artist}`);
    return state.other;
  },
  guestsOn: async (trackId: number) => {
    state.calls.push(`guests:${trackId}`);
    return state.guests;
  },
  trackEngagement: async (trackId: number, userId: number) => {
    state.calls.push(`engagement:${trackId}:${userId}`);
    return { plays: userId ? state.trackPlays : 0, loved: userId ? state.loved : false, loves: state.loves };
  },
  albumsWithTrack: async (trackId: number, artist: string) => {
    state.calls.push(`albums-with:${trackId}:${artist}`);
    return state.trackAlbums;
  },
}));

const { albumPage, artistPage, similarWithTags, trackPage } = await import("./pages");

const artist = {
  id: 3,
  name: "Artist",
  mbid: "stored-artist",
  spotifyId: "spotify-artist",
  imageId: "artist-image",
  metaAt: null,
  baseListeners: 100,
  basePlaycount: 200,
} as never;

const album = {
  id: 5,
  artistId: 3,
  title: "Album",
  artist: "Artist",
  mbid: "stored-album",
  releaseDate: "2020-01-01",
  imageId: null,
  artistImage: "artist-image",
  baseListeners: 30,
  basePlaycount: 40,
} as never;

const track = {
  id: 9,
  artistId: 3,
  title: "Track",
  artist: "Artist",
  duration: 200,
  albumTitle: "Album",
  albumImage: "album-image",
  artistImage: "artist-image",
  albumId: 5,
  baseListeners: 5,
  basePlaycount: 6,
} as never;

beforeEach(() => {
  state.bases = [];
  state.artistMbid = "corrected-artist";
  state.albumMbid = "";
  state.imageCount = 4;
  state.seriesWeek = 0;
  state.seriesCount = 3;
  state.trackRows = [
    { position: 1, id: 11, title: "One", duration: 200, playcount: 10, listeners: 5, loved: 1, listened: true },
    { position: 2, id: 12, title: "Two", duration: 100, playcount: 4, listeners: 2, loved: 0, listened: false },
  ];
  state.tagNames = new Map();
  state.cache.clear();
  state.sets = [];
  state.calls = [];
});

test("artistPage gathers stats, albums, tags, events and a weekly trend", async () => {
  const end = Math.floor((AT + SHIFT) / WEEK);
  const first = end - 25;
  state.seriesWeek = first + 25;

  const page = (await artistPage(artist, 7)) as unknown as Record<string, unknown>;

  expect(page.id).toBe(3);
  expect(page.name).toBe("Artist");
  expect(page.mbid).toBe("corrected-artist");
  expect(page.spotifyId).toBe("spotify-artist");
  expect(page.image).toBe("artist-image");
  expect(page.listeners).toBe(12);
  expect(page.playcount).toBe(34);
  expect(page.userPlaycount).toBe(5);
  expect(page.tags).toBe(state.tags);
  expect(page.myTags).toBe(state.myTags);
  expect(page.wiki).toBe(state.wiki);
  expect(page.similar).toBe(state.similarArtists);
  expect(page.topTracks).toEqual([state.topTrack]);
  expect(page.topAlbums).toBe(state.popular);
  expect(page.topSingles).toBe(state.singles);
  expect(page.latestAlbum).toBe(state.latest);
  expect(page.weekTrack).toBe(state.weekTrack);
  expect(page.albumCount).toBe(9);
  expect(page.trackCount).toBe(20);
  expect(page.imageCount).toBe(4);
  expect(page.topListeners).toBe(state.listeners);
  expect(page.events).toBe(state.events);
  expect(page.shoutCount).toBe(6);
  const trend = page.trend as { start: number; count: number }[];
  expect(trend).toHaveLength(26);
  expect(trend[0]).toEqual({ start: first * WEEK - SHIFT, count: 0 });
  expect(trend[25]).toEqual({ start: (first + 25) * WEEK - SHIFT, count: 3 });

  expect(state.calls).toContain("counts:all");
  expect(state.calls).toContain("counts:7");
  expect(state.calls).toContain(`series:week:${(first * WEEK - SHIFT).toString()}`);
  expect(state.calls).toContain(`top:${AT - 7 * 86400}:anon:1`);
  expect(state.calls).toContain("top:all:7:10");
  expect(state.calls).toContain(`events:3:${AT - 86400}:7:4`);
  expect(state.calls).toContain("latest:3:Artist");
  expect(state.calls).toContain("want:album:1");
  expect(state.calls).toContain("want:album:2");
});

test("page builders pass the loaded base totals to counts", async () => {
  await artistPage(artist, 7);
  expect(state.bases).toEqual([{ l: 100, p: 200 }]);

  state.bases = [];
  await albumPage(album, 7);
  expect(state.bases).toEqual([{ l: 30, p: 40 }]);

  state.bases = [];
  await trackPage(track, 7);
  expect(state.bases).toEqual([{ l: 5, p: 6 }]);
});

test("artistPage starts every independent query in one wave", async () => {
  const page = artistPage(artist, 7);

  expect(state.calls).toHaveLength(18);
  expect(state.calls).toContain("album-aggregates:3");
  await page;
});

test("artistPage reuses the cached weekly trend", async () => {
  const first = await artistPage(artist, 7);
  state.calls = [];

  const second = await artistPage(artist, 7);

  expect(second.trend).toEqual(first.trend);
  expect(state.calls.some((call) => call.startsWith("series:"))).toBe(false);
});

test("artistPage without a viewer counts only the whole audience", async () => {
  await artistPage(artist, undefined);

  expect(state.calls.filter((call) => call.startsWith("counts:"))).toEqual(["counts:all"]);
  expect(state.calls).toContain("top:all:anon:10");
  expect(state.calls).toContain(`events:3:${AT - 86400}:0:4`);
});

test("artistPage falls back to the stored MusicBrainz id", async () => {
  state.artistMbid = "";

  expect(((await artistPage(artist, undefined)) as unknown as Record<string, unknown>).mbid).toBe("stored-artist");
});

test("albumPage maps the track list and totals its duration", async () => {
  const page = (await albumPage(album, 7)) as unknown as Record<string, unknown>;

  expect(page.id).toBe(5);
  expect(page.title).toBe("Album");
  expect(page.artist).toBe("Artist");
  expect(page.mbid).toBe("stored-album");
  expect(page.image).toBeNull();
  expect(page.artistImage).toBe("artist-image");
  expect(page.releaseDate).toBe("2020-01-01");
  expect(page.imageCount).toBe(4);
  expect(page.listeners).toBe(12);
  expect(page.playcount).toBe(34);
  expect(page.userPlaycount).toBe(5);
  expect(page.listenedTrackCount).toBe(1);
  expect(page.tracks).toEqual([
    {
      position: 1,
      id: 11,
      title: "One",
      duration: 200,
      artist: "Artist",
      album: "Album",
      image: "artist-image",
      playcount: 10,
      listeners: 5,
      loved: 1,
    },
    {
      position: 2,
      id: 12,
      title: "Two",
      duration: 100,
      artist: "Artist",
      album: "Album",
      image: "artist-image",
      playcount: 4,
      listeners: 2,
      loved: 0,
    },
  ]);
  expect(page.duration).toBe(300);
  expect(page.otherAlbums).toBe(state.other);
  expect(page.trend as unknown[]).toHaveLength(26);
  expect(page.topListeners).toBe(state.listeners);
  expect(page.shoutCount).toBe(6);
  expect(state.calls).toContain("track-list:5:7");
  expect(state.calls).toContain("other:3:5:6:Artist");
  expect(state.calls).toContain("want:album:4");
});

test("albumPage reuses cached wiki text and gallery counts", async () => {
  await albumPage(album, 7);
  state.calls = [];

  const page = (await albumPage(album, 7)) as unknown as Record<string, unknown>;

  expect(page.wiki).toBe(state.wiki);
  expect(page.imageCount).toBe(4);
  expect(state.calls).not.toContain("wiki:album:5");
  expect(state.calls).not.toContain("images:album:5");
});

test("albumPage coalesces concurrent wiki and gallery lookups", async () => {
  const [first, second] = await Promise.all([albumPage(album, 7), albumPage(album, 7)]);
  const pages = [first, second] as unknown as Record<string, unknown>[];

  expect(pages[0]!.wiki).toBe(state.wiki);
  expect(pages[1]!.wiki).toBe(state.wiki);
  expect(state.calls.filter((call) => call.startsWith("wiki:album:5"))).toHaveLength(1);
  expect(state.calls.filter((call) => call.startsWith("images:album:5"))).toHaveLength(1);
});

test("albumPage uses the corrected MusicBrainz id before the stored one", async () => {
  state.albumMbid = "corrected-album";

  expect(((await albumPage(album, 0)) as unknown as Record<string, unknown>).mbid).toBe("corrected-album");
  expect(state.calls).toContain("counts:all");
  expect(state.calls).not.toContain("counts:0");
});

test("trackPage gathers guests, loves, albums and similar tracks", async () => {
  const page = (await trackPage(track, 7)) as unknown as Record<string, unknown>;

  expect(page).toEqual({
    id: 9,
    title: "Track",
    artist: "Artist",
    guests: ["Guest"],
    duration: 200,
    album: "Album",
    image: "album-image",
    artistImage: "artist-image",
    listeners: 12,
    playcount: 34,
    userPlaycount: 4,
    loved: true,
    loves: 7,
    tags: state.tags,
    myTags: state.myTags,
    wiki: state.wiki,
    albums: state.trackAlbums,
    similar: state.similarTracks,
    trend: expect.any(Array),
    topListeners: state.listeners,
    shoutCount: 6,
  });
  expect(state.calls).toContain("guests:9");
  expect(state.calls).toContain("engagement:9:7");
  expect(state.calls).toContain("albums-with:9:Artist");
  expect(state.calls).toContain("similar-tracks:9:3:7:10");
  expect(state.calls).toContain("want:album:5");
});

test("trackPage reuses cached audience counts", async () => {
  await trackPage(track, 7);
  state.calls = [];

  const page = (await trackPage(track, 7)) as unknown as Record<string, unknown>;

  expect(page.listeners).toBe(12);
  expect(page.playcount).toBe(34);
  expect(state.calls).not.toContain("counts:all");
  expect(state.calls).toContain("engagement:9:7");
});

test("trackPage with no viewer asks only for public totals", async () => {
  const page = (await trackPage(track, 0)) as unknown as Record<string, unknown>;

  expect(page.userPlaycount).toBe(0);
  expect(state.calls).toContain("engagement:9:0");
  expect(state.calls).not.toContain("plays-by:9:0");
  expect(state.calls).toContain("counts:all");
});

test("similarWithTags returns a cached list without looking anything up", async () => {
  const cached = [{ id: 1, name: "Cached", image: null, tags: ["rock"] }];
  state.cache.set("similar-artists-with-tags:3", cached);

  expect((await similarWithTags(3)) as unknown).toBe(cached);
  expect(state.calls).toEqual([]);
});

test("similarWithTags coalesces concurrent uncached lookups", async () => {
  const [first, second] = await Promise.all([similarWithTags(3), similarWithTags(3)]);

  expect(first).toEqual(second);
  expect(state.calls.filter((call) => call === "similar-artists:3:40")).toHaveLength(1);
  expect(state.calls.filter((call) => call.startsWith("tag-names:artist:")).length).toBeLessThanOrEqual(1);
});

test("similarWithTags adds up to three tags for every similar artist", async () => {
  state.tagNames = new Map([
    [11, ["rock", "shoegaze"]],
    [12, []],
  ]);
  state.similarArtists = [
    { id: 11, name: "Near", image: null },
    { id: 12, name: "Far", image: null },
  ];

  expect((await similarWithTags(3)) as unknown).toEqual([
    { id: 11, name: "Near", image: null, tags: ["rock", "shoegaze"] },
    { id: 12, name: "Far", image: null, tags: [] },
  ]);
  expect(state.calls).toContain("similar-artists:3:40");
  expect(state.calls).toContain("tag-names:artist:11,12:3");
  expect(state.sets).toEqual([
    {
      key: "similar-artists-with-tags:3",
      value: [
        { id: 11, name: "Near", image: null, tags: ["rock", "shoegaze"] },
        { id: 12, name: "Far", image: null, tags: [] },
      ],
      ttl: 600_000,
    },
  ]);
});
