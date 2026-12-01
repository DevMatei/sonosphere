import "../../test-i18n";
import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { Home as HomeData } from "../../../shared/home";
import type { TopTrack } from "../../../shared/listening";

const lib = await import("../../lib");

let home: HomeData | null = null;
mock.module("../../lib", () => ({
  ...lib,
  useApi: (path: string | null) => ({
    data: path === "/home" ? home : null,
    error: null,
    loading: false,
    reload: () => {},
    setData: () => {},
  }),
  useAuth: () => ({ me: null, setMe: () => {}, refresh: () => {} }),
  useTitle: () => {},
}));

const GuestHero = (await import("./home-hero")).default;
const { HomeHero } = await import("./home-hero");

function render(node: React.ReactNode) {
  return load(renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>));
}

const tracks: TopTrack[] = Array.from({ length: 6 }, (_, i) => ({
  id: i + 1,
  title: `Track ${i + 1}`,
  duration: 180,
  artist: `Artist ${i + 1}`,
  album: null,
  image: null,
  playcount: 1,
  listeners: 1,
  loved: 0,
}));

const data: HomeData = {
  trendingPeriod: "week",
  trendingArtists: [],
  trendingTracks: tracks,
  trendingAlbums: [],
  tags: [],
  events: [],
  stats: { scrobbles: 0, users: 1234, artists: 0, tracks: 0 },
};

beforeEach(() => {
  home = data;
});

test("HomeHero keeps its copy, calls to action and stats slot", () => {
  const $ = render(
    <HomeHero stats={<span className="stats">1,200 listeners</span>} chart={<span className="chart">Chart</span>} />
  );
  expect($("h1").text()).toBe("Track what you love.");
  expect($("a[href='/join']").text()).toBe("Join free");
  expect($("a[href='/login']").text()).toBe("Log in");
  expect($(".banner-stats-slot .stats").text()).toBe("1,200 listeners");
  expect($(".banner-inner .chart").text()).toBe("Chart");
});

test("GuestHero loads the chart and a rounded listener count", () => {
  const $ = render(<GuestHero />);
  expect($(".banner-stats").text()).toBe("Join 1,200+ users scrobbling on Sonosphere");
  expect($(".banner-chart li").length).toBe(5);
  expect($(".banner-chart ol + .banner-chart-more").text()).toBe("Explore track charts");
});

test("GuestHero hides the count until the site has ten listeners", () => {
  home = { ...data, stats: { ...data.stats, users: 9 }, trendingTracks: [] };
  const $ = render(<GuestHero />);
  expect($(".banner-stats").length).toBe(0);
  expect($(".banner-chart-more").text()).toBe("Explore track charts");
});
