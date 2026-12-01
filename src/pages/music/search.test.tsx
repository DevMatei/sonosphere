import "../../test-i18n";
import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { PlayerProvider } from "../../player";
import type { SearchResults } from "../../../shared/search";

Object.defineProperty(globalThis, "localStorage", {
  value: { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {}, key: () => null, length: 0 },
  configurable: true,
});

const lib = await import("../../lib");

let reply: (path: string | null) => unknown = () => null;
const paths: (string | null)[] = [];

mock.module("../../lib", () => ({
  ...lib,
  useApi: (path: string | null) => {
    paths.push(path);
    return { data: reply(path), error: null, loading: false, reload: () => {}, setData: () => {} };
  },
  useAuth: () => ({ me: null, setMe: () => {}, refresh: () => {} }),
  useTitle: () => {},
}));

const { SearchPage } = await import("./search");

const results: SearchResults = {
  artists: [{ id: 1, name: "Slowdive", image: null, listeners: 120 }],
  albums: [{ id: 2, title: "Souvlaki", image: null, artist: "Slowdive", listeners: 90 }],
  tracks: [
    {
      id: 3,
      title: "Alison",
      duration: 213,
      artist: "Slowdive",
      album: "Souvlaki",
      image: null,
      listeners: 80,
      playcount: 300,
      loved: 0,
    },
  ],
  tags: [{ name: "shoegaze", count: 12 }],
  users: [
    {
      id: 4,
      username: "edi",
      realname: "Edi",
      country: "FR",
      image: null,
      playcount: 42,
    },
  ],
  more: { artists: true, albums: false, tracks: false, tags: false, users: false },
  page: 1,
  limit: 20,
  offset: 0,
};

function render(url: string) {
  return load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={[url]}>
        <PlayerProvider>
          <Routes>
            <Route path="/search" element={<SearchPage />} />
          </Routes>
        </PlayerProvider>
      </MemoryRouter>
    )
  );
}

beforeEach(() => {
  paths.length = 0;
  reply = (path) => (path?.startsWith("/search") ? results : null);
});

test("asks for a term before searching", () => {
  const $ = render("/search");
  expect($("h1").text()).toBe("Search for music, tags and listeners");
  expect($("form[role='search'] input").attr("placeholder")).toBe(
    "Search for an artist, album, track, tag or listener…"
  );
  expect(paths).not.toContain("/search?q=&type=all&page=1");
});

test("renders every result group for the default search", () => {
  const $ = render("/search?q=slowdive");
  expect($("h1").text()).toBe("Search results for “slowdive”");
  expect(paths).toContain("/search?q=slowdive&type=all&page=1");
  expect(
    $(".main h2")
      .map((_, h) => $(h).text())
      .get()
  ).toEqual(["Artists", "Albums", "Tracks"]);
  expect($("a[href='/music/Slowdive']").length).toBeGreaterThan(0);
  expect($("a[href='/music/Slowdive/_/Alison']").length).toBeGreaterThan(0);
  expect($(".main .more-link").text()).toContain("More artists");
  expect($(".side").text()).toContain("shoegaze");
  expect($(".side a[href='/user/edi']").length).toBeGreaterThan(0);
});

test("narrowing to one kind shows tags, listeners and paging", () => {
  const $ = render("/search?q=slowdive&type=artists");
  expect(paths).toContain("/search?q=slowdive&type=artists&page=1");
  expect($(".tabs .active").text()).toBe("Artists");
  expect($(".tabs [aria-pressed='true']").text()).toBe("Artists");
  expect($(".tabs [aria-pressed='false']").length).toBe(5);
  expect(
    $(".main h2")
      .map((_, h) => $(h).text())
      .get()
  ).toEqual(["Artists", "Albums", "Tracks", "Tags", "Listeners"]);
  expect($(".pager").length).toBe(1);
  expect($(".pager button").first().attr("aria-disabled")).toBe("true");
});

test("reports when nothing matches", () => {
  reply = (path) =>
    path?.startsWith("/search")
      ? { ...results, artists: [], albums: [], tracks: [], tags: [], users: [], more: undefined }
      : null;
  const $ = render("/search?q=zzz");
  expect($(".state.empty").text()).toBe(
    "No music found for “zzz”. Anything you scrobble gets added to the catalogue automatically."
  );
  expect($(".main h2").length).toBe(0);
});

test("a search that matches only listeners and tags shows them instead of an empty state", () => {
  reply = (path) =>
    path?.startsWith("/search") ? { ...results, artists: [], albums: [], tracks: [], more: undefined } : null;
  const $ = render("/search?q=edi");
  expect($(".state.empty").length).toBe(0);
  expect(
    $(".main h2")
      .map((_, h) => $(h).text())
      .get()
  ).toEqual(["Tags", "Listeners"]);
  expect($(".main a[href='/user/edi']").length).toBeGreaterThan(0);
  expect($(".side a[href='/user/edi']").length).toBe(0);
});
