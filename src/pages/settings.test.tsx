import { afterAll, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import type { Me } from "../lib";
import { AuthContext } from "../lib";
import * as lib from "../lib";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { t } from "../i18n";
import { makeMe } from "./test-fixtures";

const responses = new Map<string, unknown>();
const actualLib = { ...lib };
const useApi = <T,>(path: string | null) => ({
  data: (path ? (responses.get(path) ?? null) : null) as T | null,
  error: null,
  loading: false,
  reload: () => {},
  setData: () => {},
});

mock.module("../lib", () => ({ ...actualLib, useApi }));

const { Settings } = await import("./settings");

Object.assign(globalThis, { window: { EyeDropper: undefined } });

afterAll(() => {
  mock.module("../lib", () => actualLib);
  delete (globalThis as { window?: unknown }).window;
});

function render(path: string, me: Me = makeMe()) {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/settings/:tab?" element={<Settings />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

test("renders every settings tab and the profile tab by default", () => {
  responses.set("/invites/mine", { link: "https://sonosphere.fm/invite/abc", invited: 2 });
  const $ = render("/settings");
  expect($("h1").text()).toBe(t("settings.title"));
  expect(
    $(".tabs a")
      .map((_, el) => $(el).attr("href"))
      .get()
  ).toEqual([
    "/settings",
    "/settings/appearance",
    "/settings/privacy",
    "/settings/notifications",
    "/settings/account",
    "/settings/applications",
    "/settings/data",
  ]);
  expect($(".tabs a[aria-current='page']").attr("href")).toBe("/settings");
  expect($(".section h2").first().text()).toBe(t("settings.avatar"));
  expect($(".copy-value").text()).toContain("https://sonosphere.fm/invite/abc");
  expect(
    $(".section h2")
      .map((_, el) => $(el).text())
      .get()
  ).not.toContain(t("settings.appearance"));
});

test("switches the pane to the tab in the route", () => {
  const $ = render("/settings/notifications");
  expect($(".tabs a[aria-current='page']").attr("href")).toBe("/settings/notifications");
  expect($("body").text()).toContain(t("settings.onScreenAlerts"));
  expect($(".section h2").first().text()).not.toBe(t("settings.avatar"));
  expect($(".ob-title").length).toBe(0);
});

test("keeps the tabs when the route names no known pane", () => {
  const $ = render("/settings/nope");
  expect($(".tabs a").length).toBe(7);
  expect($(".section").length).toBe(0);
  expect($(".tabs a[aria-current='page']").length).toBe(0);
});
