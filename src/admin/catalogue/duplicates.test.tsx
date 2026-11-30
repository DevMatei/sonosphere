import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { CatalogueDuplicates } from "../../../shared/admin-content";
import type { ApiError } from "../../lib";

const state = {
  page: null as CatalogueDuplicates | null,
  error: null as ApiError | null,
};

mock.module("../../lib", () => ({
  useAuth: () => ({ me: null, setMe: () => {}, refresh: () => {} }),
  useApi: (path: string | null) =>
    path === "/admin/catalogue/duplicates"
      ? { data: state.page, error: state.error, loading: false, reload: () => {}, setData: () => {} }
      : { data: null, error: null, loading: false, reload: () => {}, setData: () => {} },
  useParam: () => ["", () => {}],
  api: async () => ({}),
  useTitle: () => {},
  ago: () => "",
  date: () => "",
  dateTime: () => "",
  num: (n: number) => n.toLocaleString("en"),
  qs: () => "",
  imageUrl: () => "",
  periods: () => [],
  userUrl: () => "",
  artistUrl: (name: string) => `/music/${encodeURIComponent(name)}`,
  albumUrl: () => "",
  trackUrl: () => "",
  tagUrl: () => "",
  invalidateAll: () => {},
}));

const { Duplicates } = await import("./duplicates");

const page: CatalogueDuplicates = {
  groups: [
    [
      { id: 1, name: "Slowdive", scrobbles: 1000, tracks: 20, albums: 3 },
      { id: 2, name: "slowdive", scrobbles: 4, tracks: 1, albums: 1 },
    ],
    [
      { id: 3, name: "Ride", scrobbles: 20, tracks: 2, albums: 1 },
      { id: 4, name: "Ride ", scrobbles: 10, tracks: 1, albums: 1 },
      { id: 5, name: "RIDE", scrobbles: 1, tracks: 1, albums: 1 },
    ],
  ],
};

function render() {
  return load(
    renderToStaticMarkup(
      <MemoryRouter>
        <Duplicates />
      </MemoryRouter>
    )
  );
}

test("shows each duplicate group with the first artist kept by default", () => {
  state.page = page;
  state.error = null;
  const $ = render();
  expect($.text()).toContain("Pick the one to keep");
  expect($("input[type='radio'][name='dup-0']").length).toBe(2);
  expect($("input[type='radio'][name='dup-1']").length).toBe(3);
  expect($("input[type='radio']:checked").length).toBe(2);
  expect($("input[type='radio']").first().attr("checked")).toBeDefined();
  expect($("a[href='/music/Slowdive']").text()).toBe("view");
  expect($("a[href='/music/slowdive']").text()).toBe("view");
  expect($.text()).toContain("1,000 scrobbles");
  expect($.text()).toContain("20 tracks");
  expect($.text()).toContain("3 albums");
  expect($.text()).toContain("Keep “Slowdive”, merge 1 other");
  expect($.text()).toContain("Keep “Ride”, merge 2 others");
});

test("no likely duplicates shows the empty state", () => {
  state.page = { groups: [] };
  state.error = null;
  const $ = render();
  expect($(".state.empty").text()).toBe("No likely duplicates.");
});

test("duplicate scan errors render the shared error state", () => {
  state.page = null;
  state.error = Object.assign(new Error("Scan unavailable"), { status: 500 });
  const $ = render();
  expect($(".state.error").text()).toContain("Scan unavailable");
});
