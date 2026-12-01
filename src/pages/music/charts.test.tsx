import "../../test-i18n";
import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { PlayerProvider } from "../../player";
import type { EventSummary } from "../../../shared/events";
import type { ChartsOverview } from "../../../shared/home";
import type { TopAlbum, TopArtist, TopTrack } from "../../../shared/listening";

Object.defineProperty(globalThis, "localStorage", {
  value: { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {}, key: () => null, length: 0 },
  configurable: true,
});

const lib = await import("../../lib");

let reply: (path: string | null) => unknown = () => null;
let failure: Error | null = null;
const paths: (string | null)[] = [];

mock.module("../../lib", () => ({
  ...lib,
  useApi: (path: string | null) => {
    paths.push(path);
    return { data: failure ? null : reply(path), error: failure, loading: false, reload: () => {}, setData: () => {} };
  },
  useAuth: () => ({ me: null, setMe: () => {}, refresh: () => {} }),
  useTitle: () => {},
}));

const { Charts } = await import("./charts");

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
const event: EventSummary = {
  id: 4,
  title: "Slowdive live",
  venue: "Paradise",
  city: "Paris",
  country: "FR",
  startsAt: 1800000000,
  timezone: "Europe/Paris",
  timeKnown: true,
  creator: null,
  source: "manual",
  going: 3,
  interested: 1,
  status: null,
  artists: [{ name: "Slowdive", image: null }],
};
const overview: ChartsOverview = {
  tracks: [track],
  artists: [artist],
  albums: [album],
  tags: [{ name: "shoegaze", count: 12, taggers: 4 }],
  events: [event],
  popularTags: [{ name: "dream pop", count: 5 }],
};

function render(url: string) {
  return load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={[url]}>
        <PlayerProvider>
          <Routes>
            <Route path="/charts" element={<Charts />} />
          </Routes>
        </PlayerProvider>
      </MemoryRouter>
    )
  );
}

beforeEach(() => {
  failure = null;
  paths.length = 0;
  reply = (path) => (path?.startsWith("/charts") ? overview : null);
});

test("overview leads with the top item of every chart", () => {
  const $ = render("/charts");
  expect(paths).toContain("/charts/overview?period=overall");
  expect($("h1").text()).toBe("Charts");
  const columns = $(".main section")
    .map((_, s) => $(s).find("h2").first().text())
    .get();
  expect(columns).toEqual(["Top Tracks", "Top Artists", "Top Albums", "Top Tags"]);
  expect($("a[href='/music/Slowdive/_/Alison']").length).toBeGreaterThan(0);
  expect($("a[href='/music/Slowdive']").length).toBeGreaterThan(0);
  expect($("a[href='/tag/shoegaze']").length).toBeGreaterThan(0);
  expect($(".side").text()).toContain("Slowdive live");
  expect($("a[href='/tag/dream+pop']").text()).toBe("dream pop");
});

test("overview shows empty states when a period has no listening", () => {
  reply = (path) =>
    path?.startsWith("/charts") ? { tracks: [], artists: [], albums: [], tags: [], events: [], popularTags: [] } : null;
  const $ = render("/charts?period=7day");
  expect(paths).toContain("/charts/overview?period=7day");
  expect($(".state.empty").length).toBe(5);
  expect($(".state.empty").first().text()).toBe("Nothing charted for this period yet.");
});

test("a failed overview shows an error with retry instead of empty charts", () => {
  failure = Object.assign(new Error("Server unavailable"), { status: 503 });
  const $ = render("/charts");
  expect($(".state.error").text()).toContain("Server unavailable");
  expect($(".state.error button").text()).toBe("Try again");
  expect($(".state.empty").length).toBe(0);
  expect($(".main section").length).toBe(0);
});

test("a kind in the query renders the paged list instead of the overview", () => {
  reply = (path) => (path?.startsWith("/charts?") ? { items: [track], total: 1, page: 1, limit: 50, offset: 0 } : null);
  const $ = render("/charts?kind=tracks");
  expect(paths).toContain("/charts?kind=tracks&period=overall&page=1&limit=50");
  expect($(".chartlist tbody tr").length).toBe(1);
  expect($("a[href='/music/Slowdive/_/Alison']").length).toBeGreaterThan(0);
  expect($(".toolbar .tabs .active").text()).toBe("Top tracks");
  expect($(".daterange").length).toBe(1);
});

test("tag charts render a ranked table without the date range", () => {
  reply = (path) =>
    path?.startsWith("/charts?")
      ? { items: [{ name: "shoegaze", count: 12, taggers: 4 }], total: 1, page: 1, limit: 50, offset: 0 }
      : null;
  const $ = render("/charts?kind=tags&page=2");
  expect(paths).toContain("/charts?kind=tags&page=2&limit=50");
  expect($(".daterange").length).toBe(0);
  expect($(".chartlist tbody tr td.c-rank").first().text()).toBe("51");
  expect($("a[href='/tag/shoegaze']").text()).toBe("shoegaze");
  expect($(".c-bar").text()).toContain("12");
  expect($(".c-bar").text()).toContain("taggings");
});

test("an unknown kind falls back to the overview", () => {
  const $ = render("/charts?kind=unknown");
  expect(paths).toContain("/charts/overview?period=overall");
  expect($("h1").text()).toBe("Charts");
});
