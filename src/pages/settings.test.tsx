import { afterAll, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import type { Me } from "../lib";
import { AuthContext } from "../lib";
import * as lib from "../lib";
import { prerender } from "react-dom/static";
import { MemoryRouter, Route, Routes, useParams } from "react-router-dom";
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

function SettingsRoute() {
  return <Settings tab={useParams().tab ?? "profile"} />;
}

async function render(path: string, me: Me = makeMe()) {
  const { prelude } = await prerender(
    <AuthContext.Provider value={{ me, setMe: () => {}, refresh: () => {} }}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/settings/:tab?" element={<SettingsRoute />} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>
  );
  return load(await new Response(prelude).text());
}

test("renders every settings tab and the profile tab by default", async () => {
  responses.set("/invites/mine", { link: "https://sonosphere.fm/invite/abc", invited: 2 });
  const $ = await render("/settings");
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

test("switches the pane to the tab in the route", async () => {
  const $ = await render("/settings/notifications");
  expect($(".tabs a[aria-current='page']").attr("href")).toBe("/settings/notifications");
  expect($("body").text()).toContain(t("settings.onScreenAlerts"));
  expect($(".section h2").first().text()).not.toBe(t("settings.avatar"));
  expect($(".ob-title").length).toBe(0);
});

test("keeps the tabs when the route names no known pane", async () => {
  const $ = await render("/settings/nope");
  expect($(".tabs a").length).toBe(7);
  expect($(".section").length).toBe(0);
  expect($(".tabs a[aria-current='page']").length).toBe(0);
});
