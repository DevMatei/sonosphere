import { beforeEach, expect, mock, test } from "bun:test";
import type { ChartRequest } from "../../shared/charts";
import type { User } from "../users/repo";
import type { Viewer } from "../http";
import { coarse, FOREVER } from "../listening/period";

let serial = 1000;
const unique = () => serial++;

const target = {
  id: 7,
  username: "ada",
  banned: false,
  privateListening: false,
  hideRecent: false,
} as User;

const state = {
  user: target,
  viewer: { id: 1, username: "viewer" } as Viewer,
  requireError: null as Error | null,
  canSee: true,
  canSeeCharts: true,
  albums: [] as Record<string, unknown>[],
  artists: [] as Record<string, unknown>[],
  artistRows: new Map<string, { id: number; imageId: string | null }>(),
  requireArtistId: 0,
  dates: new Map<number, string | null>(),
  singles: new Map<number, string[]>(),
  tags: new Map<number, string[]>(),
  calls: [] as string[],
};

mock.module("../users/service", () => ({
  requireVisibleUser: async (name: string | null, viewer: Viewer | null) => {
    state.calls.push(`user:${name}:${viewer?.id ?? "anon"}`);
    if (state.requireError) throw state.requireError;
    return state.user;
  },
  canSee: () => state.canSee,
  canSeeCharts: () => state.canSeeCharts,
}));

mock.module("../catalog/repo", () => ({
  findArtists: async (names: string[]) => {
    state.calls.push(`find:${names.join(",")}`);
    const found = new Map();
    for (const name of names) {
      const artist = state.artistRows.get(name);
      if (artist) found.set(name, { ...artist, name, nameNorm: name });
    }
    return found;
  },
  releaseDates: async (ids: number[]) => {
    state.calls.push(`dates:${ids.join(",")}`);
    return new Map(ids.flatMap((id) => (state.dates.has(id) ? [[id, state.dates.get(id)!]] : [])));
  },
  singleTitlesByArtist: async (ids: number[]) => {
    state.calls.push(`singles:${ids.join(",")}`);
    return new Map(ids.flatMap((id) => (state.singles.has(id) ? [[id, state.singles.get(id)!]] : [])));
  },
}));

mock.module("../catalog/service", () => ({
  requireArtist: async (name: string) => {
    state.calls.push(`artist:${name}`);
    return { id: state.requireArtistId, name };
  },
}));

mock.module("../listening/repo", () => ({
  topAlbumsWithoutTotal: async (scope: unknown, limit: number, offset: number) => {
    state.calls.push(`albums:${JSON.stringify(scope)}:${limit}:${offset}`);
    return state.albums.slice(offset, offset + limit);
  },
  topArtistsWithoutTotal: async (scope: unknown, limit: number, offset: number) => {
    state.calls.push(`artists:${JSON.stringify(scope)}:${limit}:${offset}`);
    return state.artists.slice(offset, offset + limit);
  },
}));

mock.module("../tags/repo", () => ({
  topTagNamesByItem: async (type: string, ids: number[], limit: number) => {
    state.calls.push(`tags:${type}:${ids.join(",")}:${limit}`);
    return new Map(ids.flatMap((id) => (state.tags.has(id) ? [[id, state.tags.get(id)!]] : [])));
  },
}));

const { gather } = await import("./data");

const req = (over: Partial<ChartRequest> = {}): ChartRequest => ({
  username: "ada",
  kind: "albums",
  period: "weekly",
  from: 100,
  to: 200,
  width: 2,
  height: 1,
  titles: "titles",
  skip: false,
  rainbow: false,
  sfw: false,
  hideSingles: false,
  releaseFilter: "",
  artist: "",
  genres: [],
  censorArtists: "",
  censorAlbums: "",
  ...over,
});

const album = (over: Record<string, unknown> = {}) => ({
  id: unique(),
  artist: `Artist ${unique()}`,
  title: "Album",
  image: "cover",
  playcount: 5,
  ...over,
});

const artist = (over: Record<string, unknown> = {}) => ({
  id: unique(),
  name: `Artist ${unique()}`,
  image: null,
  playcount: 5,
  ...over,
});

beforeEach(() => {
  state.user = target;
  state.viewer = { id: 1, username: "viewer" } as Viewer;
  state.requireError = null;
  state.canSee = true;
  state.canSeeCharts = true;
  state.albums = [];
  state.artists = [];
  state.artistRows = new Map();
  state.requireArtistId = 0;
  state.dates = new Map();
  state.singles = new Map();
  state.tags = new Map();
  state.calls = [];
});

test("album charts map rows, fill missing artist art and apply censor lists", async () => {
  const a = album({ title: "First", image: null, playcount: 12 });
  const b = album({ title: "Second", playcount: 9 });
  state.albums = [a, b, album({ title: "Third" })];
  state.artistRows.set(String(a.artist).trim().toLowerCase(), { id: 501, imageId: "artist-image" });
  const request = req({ censorArtists: `${a.artist}, nsfw: ${b.artist}` });

  const found = await gather(request, state.viewer);

  expect(found.status).toBe("Ok");
  if (found.status !== "Ok") throw new Error("expected a chart");
  expect(found.items).toEqual([
    {
      id: a.id,
      artist: a.artist,
      album: "First",
      image: "artist-image",
      plays: 12,
      censored: true,
      nsfw: false,
    },
    {
      id: b.id,
      artist: b.artist,
      album: "Second",
      image: "cover",
      plays: 9,
      censored: false,
      nsfw: true,
    },
  ]);
  expect(state.calls[0]).toBe(`user:ada:1`);
  expect(state.calls).toContain(`find:${String(a.artist).trim().toLowerCase()}`);
  expect(state.calls).toContain(`albums:${JSON.stringify({ userId: 7, from: 100, to: 200, viewerId: 1 })}:200:0`);
});

test("censor entries may target a whole album", async () => {
  const a = album({ artist: "Blur", title: "Parklife" });
  state.albums = [a];

  const hidden = await gather(req({ width: 1, censorAlbums: "nsfw: blur — parklife" }), state.viewer);
  expect(hidden.status).toBe("Ok");
  if (hidden.status !== "Ok") throw new Error("expected a chart");
  expect(hidden.items[0]).toMatchObject({ censored: false, nsfw: true });

  const shown = await gather(req({ width: 1, censorAlbums: "Blur - Parklife" }), state.viewer);
  expect(shown.status).toBe("Ok");
  if (shown.status !== "Ok") throw new Error("expected a chart");
  expect(shown.items[0]).toMatchObject({ censored: true, nsfw: false });
});

test("artist charts use names and never look up release art", async () => {
  state.artists = [artist({ name: "Radio Head", image: "pic" }), artist({ name: "Blur" })];
  state.calls = [];

  const found = await gather(req({ kind: "artists", width: 2 }), state.viewer);

  expect(found.status).toBe("Ok");
  if (found.status !== "Ok") throw new Error("expected a chart");
  expect(found.items).toEqual([
    {
      id: state.artists[0]!.id as number,
      artist: "Radio Head",
      album: null,
      image: "pic",
      plays: 5,
      censored: false,
      nsfw: false,
    },
    {
      id: state.artists[1]!.id as number,
      artist: "Blur",
      album: null,
      image: null,
      plays: 5,
      censored: false,
      nsfw: false,
    },
  ]);
  expect(state.calls.some((call) => call.startsWith("find:"))).toBe(false);
});

test("private listening returns Hidden before any chart query", async () => {
  state.canSeeCharts = false;

  const found = await gather(req({ width: 3, height: 2, skip: true, sfw: true }), state.viewer);

  expect(found).toEqual({ status: "Hidden", amount: 0, extra: 8 });
  expect(state.calls).toEqual(["user:ada:1"]);
});

test("a short chart reports that there were simply too few plays", async () => {
  state.albums = [album()];

  const found = await gather(req(), state.viewer);

  expect(found).toEqual({ status: "NotEnough", amount: 1, extra: 0 });
});

test("release filters look all time and report which release filter fell short", async () => {
  const old = album();
  const recent = album();
  state.albums = [old, recent];
  state.dates = new Map([
    [old.id as number, "1995-04-01"],
    [recent.id as number, "2004-01-01"],
  ]);

  const year = await gather(req({ releaseFilter: "2004" }), state.viewer);
  expect(year).toEqual({ status: "NotEnoughReleaseYear", amount: 1, extra: 0 });
  expect(state.calls).toContain(`albums:${JSON.stringify({ userId: 7, from: 0, to: FOREVER, viewerId: 1 })}:2000:0`);

  state.calls = [];
  const decade = await gather(req({ releaseFilter: "1990s" }), state.viewer);
  expect(decade).toEqual({ status: "NotEnoughReleaseDecade", amount: 1, extra: 0 });
  expect(state.calls).toContain(`albums:${JSON.stringify({ userId: 7, from: 0, to: FOREVER, viewerId: 1 })}:2000:0`);
});

test("hiding singles removes albums by title and reports the shortage", async () => {
  const first = album({ artist: "Singles Artist", title: "Song 2" });
  const second = album({ artist: "Singles Artist", title: "Parklife" });
  state.albums = [first, second];
  state.artistRows.set("singles artist", { id: 99, imageId: null });
  state.singles = new Map([[99, ["Song 2", "Parklife"]]]);

  const found = await gather(req({ hideSingles: true }), state.viewer);

  expect(found).toEqual({ status: "NotEnoughNonSingles", amount: 0, extra: 0 });
  expect(state.calls).toContain("singles:99");
});

test("genre filters match normalised tags and scan filtered pages", async () => {
  const post = album({ artist: "Mogwai" });
  const pop = album({ artist: "Pop Artist" });
  state.albums = [post, pop, album({ artist: "Other" })];
  state.artistRows = new Map([
    ["mogwai", { id: 11, imageId: null }],
    ["pop artist", { id: 12, imageId: null }],
    ["other", { id: 13, imageId: null }],
  ]);
  state.tags = new Map([
    [11, ["Post Rock"]],
    [12, ["Pop"]],
    [13, []],
  ]);

  const found = await gather(req({ genres: ["post-rock"], width: 2 }), state.viewer);

  expect(found).toEqual({ status: "NotEnough", amount: 1, extra: 0 });
  expect(state.calls).toContain("tags:artist:11,12,13:8");
});

test("genre filters resolve artist metadata once across the whole scan", async () => {
  const albums = Array.from({ length: 2501 }, (_, i) => album({ artist: `Scan Artist ${i}` }));
  state.albums = albums;
  state.artistRows = new Map(
    albums.map((row, i) => [String(row.artist).trim().toLowerCase(), { id: 5000 + i, imageId: null }])
  );
  state.tags = new Map([[5000, ["Post Rock"]]]);

  const found = await gather(req({ genres: ["post-rock"], width: 1 }), state.viewer);

  expect(found.status).toBe("Ok");
  expect(state.calls.filter((call) => call.startsWith("find:"))).toHaveLength(1);
  expect(state.calls.filter((call) => call.startsWith("tags:artist:"))).toHaveLength(1);
  const scans = state.calls.filter((call) => call.startsWith("albums:"));
  expect(scans).toHaveLength(5);
  expect(scans.every((call) => call.includes(":2000:"))).toBe(true);
});

test("an artist filter scopes the chart and keeps it all time", async () => {
  state.requireArtistId = 77;
  state.albums = [album({ artist: "Radio Head" })];

  const found = await gather(req({ artist: "Radio Head", width: 1 }), state.viewer);

  expect(found.status).toBe("Ok");
  expect(state.calls).toContain("artist:Radio Head");
  expect(state.calls).toContain(
    `albums:${JSON.stringify({ userId: 7, from: 0, to: FOREVER, viewerId: 1, artistId: 77 })}:200:0`
  );
});

test("listeners who hide recent plays only see coarsened explicit windows", async () => {
  state.canSee = false;
  state.albums = [album()];
  const request = req({ width: 1, from: 1_000_000, to: 1_050_000 });

  await gather(request, state.viewer);

  expect(state.calls).toContain(
    `albums:${JSON.stringify({ userId: 7, from: coarse([1_000_000, 1_050_000])[0], to: coarse([1_000_000, 1_050_000])[1], viewerId: 1 })}:200:0`
  );
});

test("artist lookups are cached between charts", async () => {
  const a = album({ image: null });
  state.albums = [a];
  const name = String(a.artist).trim().toLowerCase();
  state.artistRows.set(name, { id: 404, imageId: "cached" });

  const first = await gather(req({ width: 1 }), state.viewer);
  const second = await gather(req({ width: 1 }), state.viewer);

  expect(first.status).toBe("Ok");
  expect(second.status).toBe("Ok");
  expect(state.calls.filter((call) => call === `find:${name}`)).toHaveLength(1);
});

test("a missing user propagates the service error", async () => {
  state.requireError = new Error("user not found");

  await expect(gather(req(), state.viewer)).rejects.toThrow("user not found");
  expect(state.calls).toEqual(["user:ada:1"]);
});
