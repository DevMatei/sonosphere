import "../test-i18n";
import { afterAll, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import * as lib from "../lib";
import type { ApiError } from "../lib";
import { PlayerProvider } from "../player";
import type { Me } from "../../shared/auth";
import type { CosmeticsState } from "../../shared/cosmetics";

type Query = { data: CosmeticsState | null; error: ApiError | null; loading: boolean };
let query: Query = { data: null, error: null, loading: false };
const recent = {
  page: 1,
  limit: 1,
  offset: 0,
  items: [],
  nowPlaying: { artist: "Burial", title: "Archangel", album: "Untrue", image: null, duration: 238 },
};

const me = {
  username: "alice",
  image: null,
  usernameFont: "default",
  cosmetics: [],
} as unknown as Me;
const setMe = mock();

mock.module("../lib", () => ({
  ...lib,
  api: mock(async () => ({})),
  invalidateProfile: mock(),
  useApi: (path: string) => ({
    ...(path.startsWith("/user/recent") ? { data: recent, error: null, loading: false } : query),
    reload: () => {},
    setData: () => {},
  }),
}));

const CosmeticsSettings = (await import("./cosmetics-settings")).default;

const state: CosmeticsState = {
  owned: [
    { id: "ears.cat", name: "Cat Ears", slot: "accessory", description: "", colors: ["orange", "black"] },
    { id: "name.rainbow", name: "Rainbow Cycle", slot: "name_fx", description: "", colors: ["non-pastel", "pastel"] },
    { id: "frame.laurel", name: "Gold Laurel", slot: "frame", description: "", colors: [] },
  ],
  equipped: [
    { slot: "accessory", id: "ears.cat", options: { color: "orange" } },
    { slot: "name_fx", id: "name.rainbow", options: { color: "pastel" } },
  ],
  showCosmetics: true,
};

function render() {
  return load(
    renderToStaticMarkup(
      <lib.AuthContext.Provider value={{ me, setMe, refresh: mock() }}>
        <MemoryRouter>
          <PlayerProvider>
            <CosmeticsSettings />
          </PlayerProvider>
        </MemoryRouter>
      </lib.AuthContext.Provider>
    )
  );
}

test("shows the preview, slot tabs and owned accessories with swatches", () => {
  query = { data: state, error: null, loading: false };
  const $ = render();
  expect($("section header h2").text()).toBe("Cosmetics");
  expect($(".cos-preview").length).toBe(1);
  const controls = $(".cos-preview-controls button");
  expect(controls.eq(0).text()).toBe("Now scrobbling");
  expect(controls.eq(0).attr("aria-pressed")).toBe("false");
  expect(controls.eq(1).text()).toBe("Replay preview");
  expect(controls.eq(1).attr("disabled")).toBeUndefined();
  expect($(".cos-preview .now").length).toBe(0);
  expect($(".cos-master button").text()).toBe("Show cosmetics: on");
  expect($(".cos-master button").attr("aria-pressed")).toBe("true");

  const tabs = $("[role=tab]");
  expect(tabs.length).toBe(5);
  expect(tabs.eq(0).attr("aria-selected")).toBe("true");
  expect(tabs.eq(0).text()).toContain("accessory");
  expect(tabs.eq(0).text()).toContain("1");
  expect(tabs.eq(1).attr("aria-selected")).toBe("false");

  expect($("[role=tabpanel]").attr("aria-labelledby")).toBe("cos-tab-accessory");
  const items = $(".cos-item");
  expect(items.length).toBe(2);
  expect(items.eq(0).text()).toBe("None");
  expect(items.eq(0).attr("data-equipped")).toBeUndefined();
  expect(items.eq(1).attr("data-equipped")).toBe("");
  expect(items.eq(1).text()).toContain("Cat Ears");
  expect(items.eq(1).find("button.cos-item-main").attr("aria-pressed")).toBe("true");
  const swatches = items.eq(1).find("button.cos-swatch");
  expect(swatches.length).toBe(2);
  expect(swatches.eq(0).attr("aria-pressed")).toBe("true");
  expect(swatches.eq(1).attr("aria-pressed")).toBe("false");
});

test("an empty slot explains how to get cosmetics and preview replay is unavailable", () => {
  query = {
    data: { owned: [], equipped: [], showCosmetics: false },
    error: null,
    loading: false,
  };
  const $ = render();
  expect($(".cos-master button").text()).toBe("Show cosmetics: off");
  expect($(".cos-master button").attr("aria-pressed")).toBe("false");
  expect($(".cos-preview-controls button").eq(1).attr("aria-disabled")).toBe("true");
  expect($("[role=tabpanel]").text()).toBe("Ask an admin to get something for this slot.");
  expect($(".cos-item").length).toBe(0);
});

test("a scrobble effect previews the latest track as now scrobbling", () => {
  query = {
    data: { ...state, equipped: [{ slot: "scrobble_fx", id: "scrob.spark", options: {} }] },
    error: null,
    loading: false,
  };
  const $ = render();
  expect($(".cos-preview-controls button").eq(0).attr("aria-pressed")).toBe("true");
  expect($(".cos-preview .now .c-name").text()).toContain("Archangel");
  expect($(".cos-preview .now .np").text()).toContain("Scrobbling now");
});

test("a slot with cosmetics but none equipped offers the none choice", () => {
  query = {
    data: {
      owned: [state.owned[0]],
      equipped: [],
      showCosmetics: true,
    },
    error: null,
    loading: false,
  };
  const $ = render();
  const items = $(".cos-item");
  expect(items.length).toBe(2);
  expect(items.eq(0).find("button").attr("aria-pressed")).toBe("true");
  expect(items.eq(1).find("button").attr("aria-pressed")).toBe("false");
  expect(items.eq(1).find("button.cos-swatch").length).toBe(0);
});

test("a failed load shows the shared error box", () => {
  query = {
    data: null,
    error: Object.assign(new Error("Cosmetics unavailable"), { status: 500 }) as ApiError,
    loading: false,
  };
  const $ = render();
  expect($(".state.error").text()).toContain("Cosmetics unavailable");
  expect($(".cos-settings").length).toBe(0);
});

afterAll(() => mock.restore());
