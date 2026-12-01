import "../../test-i18n";
import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { PlayerProvider } from "../../player";
import type { Me } from "../../../shared/auth";
import type { Home as HomeData, Recommended } from "../../../shared/home";
import type { Blasts, TopAlbum, TopArtist, TopTrack } from "../../../shared/listening";
import type { UserRecent } from "../../../shared/users";

let storage: Record<string, string> = {};
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (key: string) => storage[key] ?? null,
    setItem: (key: string, value: string) => {
      storage[key] = value;
    },
    removeItem: (key: string) => {
      delete storage[key];
    },
    clear: () => {
      storage = {};
    },
    key: () => null,
    length: 0,
  },
  configurable: true,
});

const lib = await import("../../lib");

let me: Me | null = null;
let reply: (path: string | null) => unknown = () => null;

mock.module("../../lib", () => ({
  ...lib,
  useApi: (path: string | null) => ({
    data: reply(path),
    error: null,
    loading: false,
    reload: () => {},
    setData: () => {},
  }),
  useAuth: () => ({ me, setMe: () => {}, refresh: () => {} }),
  useTitle: () => {},
}));

const { Home } = await import("./home");

const track: TopTrack = {
  id: 1,
  title: "Alison",
  duration: 213,
  artist: "Slowdive",
  album: "Souvlaki",
  image: null,
  playcount: 300,
  listeners: 80,
  loved: 0,
};
const artist: TopArtist = { id: 2, name: "Slowdive", image: null, playcount: 300, listeners: 80 };
const album: TopAlbum = {
  id: 3,
  title: "Souvlaki",
  image: null,
  artist: "Slowdive",
  playcount: 300,
  listeners: 80,
};

const home: HomeData = {
  trendingPeriod: "week",
  trendingArtists: [artist],
  trendingTracks: [track],
  trendingAlbums: [album],
  tags: [{ name: "shoegaze", count: 9 }],
  events: [],
  stats: { scrobbles: 100, users: 50, artists: 10, tracks: 20 },
  friendLoves: [
    {
      id: 4,
      title: "Machine Gun",
      duration: 250,
      artist: "Slowdive",
      album: "Souvlaki",
      image: null,
      lovedAt: 1700000000,
      user: "ada",
      userImage: null,
      loved: 1,
    },
  ],
};

const recommended: Recommended = {
  artists: [
    {
      id: 5,
      name: "Ride",
      image: null,
      listeners: 40,
      because: ["Slowdive"],
      tags: ["shoegaze"],
      via: "similar",
    },
  ],
  tracks: [track],
  albums: [album],
  events: [],
  listened: true,
};

const recent: UserRecent = {
  items: [
    {
      id: 6,
      playedAt: 1700000000,
      trackId: 1,
      title: "Alison",
      duration: 213,
      artist: "Slowdive",
      album: "Souvlaki",
      image: null,
      user: "edi",
      userImage: null,
      loved: 0,
    },
  ],
  total: 1,
  page: 1,
  limit: 5,
  offset: 0,
  nowPlaying: null,
};

const blasts: Blasts = {
  date: "2024-01-01",
  years: [
    { year: 2024, from: "2024-01-01", to: "2024-01-07", playcount: 120, topArtists: [artist], topTracks: [track] },
  ],
};

function render() {
  return load(
    renderToStaticMarkup(
      <MemoryRouter>
        <PlayerProvider>
          <Home />
        </PlayerProvider>
      </MemoryRouter>
    )
  );
}

beforeEach(() => {
  storage = {};
  me = null;
  reply = (path) => {
    if (path === "/home") return home;
    if (path === "/recommended") return recommended;
    if (path?.startsWith("/user/recent")) return recent;
    if (path?.startsWith("/user/blasts")) return blasts;
    return null;
  };
});

test("guests see the public charts and no signed-in controls", () => {
  const $ = render();
  expect($(".tabs .active").length).toBe(0);
  expect($(".welcome").length).toBe(0);
  expect($(".play-rows").length).toBe(0);
  expect(
    $(".main h2")
      .map((_, h) => $(h).text())
      .get()
  ).toEqual(expect.arrayContaining(["Trending artists", "Top tracks this week", "Albums on the rise"]));
  expect($("a[href='/music/Slowdive/_/Alison']").length).toBeGreaterThan(0);
  expect($(".side").text()).toContain("shoegaze");
});

test("signed-in listeners get their feed, recommendations and recent history", () => {
  me = { id: 1, username: "edi", role: "user" } as Me;
  const $ = render();
  expect($(".tabs a.active").text()).toBe("All recommendations");
  expect($(".welcome h1").text()).toBe("Welcome to Sonosphere, edi!");
  expect($(".recs").text()).toContain("Ride");
  expect(
    $(".main h2")
      .map((_, h) => $(h).text())
      .get()
  ).toEqual(
    expect.arrayContaining(["Your recent tracks", "Trending artists", "Top tracks this week", "Albums on the rise"])
  );
  expect($(".play-rows").text()).toContain("Play your library");
  expect($(".side").text()).toContain("This week in 2024");
  expect($(".side").text()).toContain("Loved by friends");
  expect($(".side").text()).toContain("Machine Gun");
  expect($(".tabs a[href='/recommended']").length).toBe(1);
});

test("a dismissed welcome stays hidden", () => {
  me = { id: 1, username: "edi", role: "user" } as Me;
  storage["spin:welcome"] = "0";
  const $ = render();
  expect($(".welcome").length).toBe(0);
  expect($(".recs").length).toBe(1);
});

test("listeners without scrobbles are asked to import instead of recommended music", () => {
  me = { id: 1, username: "edi", role: "user" } as Me;
  reply = (path) => {
    if (path === "/home") return home;
    if (path === "/recommended") return { ...recommended, listened: false };
    return null;
  };
  const $ = render();
  expect($(".import-prompt").text()).toContain("Import your scrobbles");
  expect($(".recs").length).toBe(0);
});
