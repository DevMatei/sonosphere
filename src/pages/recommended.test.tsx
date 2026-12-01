import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { t } from "../i18n";
import { AuthContext } from "../lib";
import type { Me } from "../../shared/auth";
import type { EventSummary } from "../../shared/events";
import type { Recommended as RecommendedData } from "../../shared/home";

let data: unknown = null;
let error: Error | null = null;

const actual = await import("../lib");
mock.module("../lib", () => ({
  ...actual,
  useApi: <T,>(path: string | null) => ({
    data: (path === "/recommended" ? data : null) as T | null,
    error: path === "/recommended" ? error : null,
    loading: false,
    reload: () => {},
    setData: () => {},
  }),
}));
mock.module("../player", () => ({
  PlayButton: ({ label }: { label?: string }) => <span data-play={label} />,
  StationButton: ({ label }: { label: string }) => <span data-station={label} />,
}));

const { Recommended } = await import("./recommended");

const artist = {
  id: 1,
  name: "Aurora",
  image: null,
  listeners: 12,
  because: ["Bjork"],
  reason: { kind: "similar" as const, artists: ["Bjork"] },
  tags: [],
  via: "similar" as const,
};

const event: EventSummary = {
  id: 9,
  title: "Winter show",
  venue: "The Hall",
  city: "Oslo",
  country: "NO",
  startsAt: 1800000000,
  timezone: "Europe/Oslo",
  timeKnown: true,
  creator: null,
  source: "user",
  going: 3,
  interested: 1,
  status: null,
  artists: [{ name: "Aurora", image: null }],
};

const base: RecommendedData = {
  artists: [artist],
  tracks: [],
  albums: [],
  events: [],
  listened: true,
};

const me = { id: 1, username: "viewer" } as Me;

function render(entry: string, d: RecommendedData = base): ReturnType<typeof load> {
  data = d;
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter initialEntries={[entry]}>
          <Recommended />
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

beforeEach(() => {
  data = null;
  error = null;
});

test("shows artist recommendations with their reason", () => {
  const $ = render("/recommended");
  expect($("h1").text()).toBe(t("music.recommendedArtists"));
  expect($("a[href='/music/Aurora']").length).toBeGreaterThan(0);
  expect($(".recs").text()).toContain("Similar to Bjork");
  expect($("nav.tabs a.active").text()).toBe(t("music.artists"));
});

test("omits unavailable reasons even when legacy attribution is present", () => {
  const $ = render("/recommended", { ...base, artists: [{ ...artist, reason: undefined }] });
  expect($(".recs article p").length).toBe(0);
  expect($(".recs").text()).toContain("Aurora");
});

test("prompts for a first scrobble before showing personalised picks", () => {
  const $ = render("/recommended?show=tracks", { ...base, listened: false });
  expect($("h1").text()).toBe(t("music.recommendedTracks"));
  expect($(".import-prompt").text()).toContain(t("music.importTitle"));
  expect($("a[href='/import']").length).toBe(1);
});

test("shows empty states for tracks and events", () => {
  const tracks = render("/recommended?show=tracks");
  expect(tracks(".state.empty").text()).toBe(t("music.noRecommendationsYet"));

  const events = render("/recommended?show=events");
  expect(events("h1").text()).toBe(t("music.recommendedEvents"));
  expect(events(".state.empty").text()).toBe(t("music.noUpcomingEvents"));
});

test("lists upcoming events on the events tab", () => {
  const $ = render("/recommended?show=events", { ...base, events: [event] });
  expect($("ul.events li").length).toBe(1);
  expect($("ul.events").text()).toContain("Winter show");
  expect($("a[href='/event/9']").length).toBe(1);
});
