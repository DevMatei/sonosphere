import { afterAll, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import * as lib from "../lib";
import { loadNamespaces } from "../i18n";
import type { ActiveSessions } from "../../shared/sessions";
import type { ApiError } from "../lib";

type Query = { data: ActiveSessions | null; error: ApiError | null; loading: boolean };
let query: Query = { data: null, error: null, loading: false };

mock.module("../lib", () => ({
  ...lib,
  api: mock(async () => ({ ok: true })),
  dateTime: () => "30 Nov 2026, 10:00",
  useApi: () => ({ ...query, reload: () => {}, setData: () => {} }),
}));

const { SessionSettings } = await import("./sessions");
await loadNamespaces("settings");

const sessions = (items: ActiveSessions["items"]): ActiveSessions => ({ items });

const current = {
  id: "a",
  userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0 Safari/537.36",
  ip: "10.0.0.1",
  createdAt: 1700000000,
  lastSeenAt: 1700000001,
  current: true,
};

const other = {
  id: "b",
  userAgent: "Mozilla/5.0 (Windows NT 10.0) Firefox/141.0",
  ip: "10.0.0.2",
  createdAt: 1700000000,
  lastSeenAt: 1700000002,
  current: false,
};

function render() {
  return load(
    renderToStaticMarkup(
      <MemoryRouter>
        <SessionSettings />
      </MemoryRouter>
    )
  );
}

test("lists sessions with device, address, activity and per-device sign out", () => {
  query = { data: sessions([other, current]), error: null, loading: false };
  const $ = render();
  expect($("section header h2").text()).toBe("Active sessions");
  expect($(".feed li").length).toBe(2);

  const rows = $(".feed li");
  expect(rows.eq(0).find("strong").text()).toBe("Chrome on Linux");
  expect(rows.eq(0).text()).toContain("This device");
  expect(rows.eq(0).find("button").length).toBe(0);
  expect(rows.eq(0).text()).toContain("10.0.0.1 · Last active 30 Nov 2026, 10:00");

  expect(rows.eq(1).find("strong").text()).toBe("Firefox on Windows");
  expect(rows.eq(1).text()).not.toContain("This device");
  expect(rows.eq(1).find("button").text()).toBe("Sign out");
  expect(rows.eq(1).find("button").attr("aria-label")).toBe(
    "Sign out Firefox on Windows, 10.0.0.2 · Last active 30 Nov 2026, 10:00"
  );

  expect($("button").last().text()).toBe("Sign out other devices");
});

test("recognizes browsers with compatibility tokens", () => {
  query = {
    data: sessions([
      { ...current, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) FxiOS/141.0 Mobile/15E148 Safari/605.1" },
      { ...other, userAgent: "Mozilla/5.0 (Linux; Android 15) Chrome/140.0 Mobile Safari/537.36 EdgA/140.0" },
    ]),
    error: null,
    loading: false,
  };
  const $ = render();
  expect(
    $(".feed li strong")
      .map((_, el) => $(el).text())
      .get()
  ).toEqual(["Firefox on iOS", "Edge on Android"]);
});

test("unknown agents get a neutral label and a single current device has no bulk action", () => {
  query = {
    data: sessions([{ ...current, userAgent: "curl/8.0" }]),
    error: null,
    loading: false,
  };
  const $ = render();
  expect($(".feed li strong").text()).toBe("Unknown device");
  expect($("button").length).toBe(0);
});

test("empty session lists render no rows or bulk sign out", () => {
  query = { data: sessions([]), error: null, loading: false };
  const $ = render();
  expect($(".feed li").length).toBe(0);
  expect($("button").length).toBe(0);
});

test("a failed load shows the API error and a retry affordance", () => {
  query = {
    data: null,
    error: Object.assign(new Error("Session lookup failed"), { status: 500 }) as ApiError,
    loading: false,
  };
  const $ = render();
  expect($(".state.error").text()).toContain("Something went wrong.");
  expect($(".state.error").text()).toContain("Session lookup failed");
  expect($(".feed").length).toBe(0);
});

test("a 404 session reply uses the empty-state wording", () => {
  query = { data: null, error: Object.assign(new Error("gone"), { status: 404 }) as ApiError, loading: false };
  const $ = render();
  expect($(".state.error").text()).toContain("Nothing here.");
});

afterAll(() => mock.restore());
