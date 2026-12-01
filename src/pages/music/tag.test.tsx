import "../../test-i18n";
import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { PlayerProvider } from "../../player";
import type { ApiError } from "../../lib";
import type { TagPage as TagData } from "../../../shared/tags";

Object.defineProperty(globalThis, "localStorage", {
  value: { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {}, key: () => null, length: 0 },
  configurable: true,
});

const lib = await import("../../lib");

type Reply = { data?: unknown; error?: ApiError | null };
let reply: (path: string | null) => Reply = () => ({});

mock.module("../../lib", () => ({
  ...lib,
  useApi: (path: string | null) => {
    const r = reply(path);
    return { data: r.data ?? null, error: r.error ?? null, loading: false, reload: () => {}, setData: () => {} };
  },
  useAuth: () => ({ me: null, setMe: () => {}, refresh: () => {} }),
  useTitle: () => {},
}));

const { TagPage } = await import("./tag");

const tag: TagData = {
  id: 42,
  name: "shoegaze",
  wiki: null,
  taggings: 1200,
  taggers: 34,
  artists: [{ id: 1, name: "Slowdive", image: null, tagCount: 4, listeners: 250, playcount: 900 }],
  albums: [],
  tracks: [
    {
      id: 9,
      title: "Alison",
      duration: 213,
      artist: "Slowdive",
      album: "Souvlaki",
      image: null,
      playcount: 500,
      listeners: 120,
      loved: 0,
    },
  ],
  related: [{ name: "dream pop", count: 8 }],
};

function render() {
  return load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={["/tag/shoegaze"]}>
        <PlayerProvider>
          <Routes>
            <Route path="/tag/:tag" element={<TagPage tab="overview" />} />
          </Routes>
        </PlayerProvider>
      </MemoryRouter>
    )
  );
}

beforeEach(() => {
  reply = (path) => (path?.startsWith("/tag") ? { data: tag } : {});
});

test("renders the tag hero, tallies and top artists", () => {
  const $ = render();
  expect($("h1").text()).toBe("shoegaze");
  expect($(".kicker").text()).toBe("Tag");
  expect($(".stats").text()).toContain("1,200");
  expect($(".stats").text()).toContain("34");
  expect($("a[href='/music/Slowdive']").length).toBeGreaterThan(0);
  expect($("a[href='/tag/dream+pop']").text()).toBe("dream pop");
  expect($("button[aria-label='Play shoegaze']").length).toBe(1);
  expect($(".main").text()).toContain("Alison");
});

test("renders empty related tags and top lists without data", () => {
  reply = (path) =>
    path?.startsWith("/tag") ? { data: { ...tag, related: [], artists: [], tracks: [], albums: [] } } : {};
  const $ = render();
  expect($(".side").text()).toContain("None yet.");
  expect($(".main").text()).toContain("Top artists");
  expect($(".main").text()).toContain("Top tracks");
});

test("shows the not-found state for a missing tag", () => {
  reply = (path) =>
    path?.startsWith("/tag")
      ? { error: Object.assign(new Error("Tag not found"), { status: 404 }) satisfies ApiError }
      : {};
  const $ = render();
  expect($(".state.error").text()).toContain("Nothing here.");
  expect($(".state.error").text()).toContain("Tag not found");
  expect($("h1").length).toBe(0);
});
