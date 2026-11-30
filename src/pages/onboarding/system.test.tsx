import { afterAll, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import * as lib from "../../lib";

const responses = new Map<string, unknown>();
const actualLib = { ...lib };
const useApi = <T,>(path: string | null) => ({
  data: (path ? (responses.get(path) ?? null) : null) as T | null,
  error: null,
  loading: false,
  reload: () => {},
  setData: () => {},
});

mock.module("../../lib", () => ({ ...actualLib, useApi }));
afterAll(() => {
  mock.module("../../lib", () => actualLib);
});

const { ALBUMS_PATH, Sky, System } = await import("./system");

const albums = [
  { id: 1, title: "One", artist: "Artist", image: "a".repeat(32) },
  { id: 2, title: "Two", artist: "Artist", image: "b".repeat(32) },
  { id: 3, title: "Three", artist: "Artist", image: "c".repeat(32) },
  { id: 4, title: "Four", artist: "Artist", image: "d".repeat(32) },
  { id: 5, title: "Five", artist: "Artist", image: null },
];

function render(step: Parameters<typeof System>[0]["step"]) {
  return load(renderToStaticMarkup(<System step={step} />));
}

test("draws the star field without exposing it to assistive tech", () => {
  const $ = load(renderToStaticMarkup(<Sky />));
  expect($(".ob-stars").attr("aria-hidden")).toBe("true");
  expect($(".ob-stars i").length).toBe(70);
});

test("keeps the orbits empty while choosing a path", () => {
  responses.set(ALBUMS_PATH, { items: albums });
  expect(render("hello")(".ob-sat").length).toBe(0);
  expect(render("origin")(".ob-sat").length).toBe(0);
  expect(render("hello")(".ob-planet").length).toBe(1);
});

test("fills the completed orbit with album art and a burst", () => {
  responses.set(ALBUMS_PATH, { items: albums });
  const $ = render("done");
  expect($(".ob-burst i").length).toBe(3);
  expect($(".ob-sat").length).toBe(4);
  expect($(".ob-sat.off").length).toBe(0);
  expect($(".ob-sat img").first().attr("src")).toBe(`/api/image/${"a".repeat(32)}?s=small`);
});

test("hides satellites that have no cover and thins the smaller orbits", () => {
  responses.set(ALBUMS_PATH, { items: albums });
  const $ = render("scrobble");
  expect($(".ob-sat").length).toBe(4);
  expect($(".ob-sat.off").length).toBe(3);
  expect($(".ob-sat img").length).toBe(4);
});

test("renders no satellites before the charts arrive", () => {
  responses.delete(ALBUMS_PATH);
  expect(render("done")(".ob-sat").length).toBe(0);
  expect(render("done")(".ob-burst").length).toBe(1);
});
