import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { AdminSettings } from "../../shared/admin-content";
import type { LabelDirectory } from "../../shared/user-labels";
import type { ApiError } from "../lib";

const state = {
  settings: null as AdminSettings | null,
  settingsError: null as ApiError | null,
  labels: { labels: [], users: {} } as LabelDirectory,
};

mock.module("../lib", () => ({
  useApi: (path: string | null) => {
    if (path === "/admin/settings")
      return {
        data: state.settings,
        error: state.settingsError,
        loading: false,
        reload: () => {},
        setData: () => {},
      };
    if (path === "/admin/user-labels")
      return { data: state.labels, error: null, loading: false, reload: () => {}, setData: () => {} };
    return { data: null, error: null, loading: false, reload: () => {}, setData: () => {} };
  },
  useAuth: () => ({ me: null, setMe: () => {}, refresh: () => {} }),
  useParam: () => ["", () => {}],
  api: async () => ({}),
  useTitle: () => {},
  ago: () => "",
  date: () => "",
  dateTime: () => "",
  num: (n: number) => String(n),
  qs: () => "",
  imageUrl: () => "",
  periods: () => [],
  userUrl: () => "",
  artistUrl: () => "",
  albumUrl: () => "",
  trackUrl: () => "",
  tagUrl: () => "",
  invalidateAll: () => {},
}));

const { SiteSettings } = await import("./settings");

const settings: AdminSettings = {
  registrationsOpen: true,
  announcement: "Server maintenance tonight",
  announcementTone: "warning",
  announcementId: 1,
  maxShoutLength: 420,
};

function render() {
  return load(
    renderToStaticMarkup(
      <MemoryRouter>
        <SiteSettings />
      </MemoryRouter>
    )
  );
}

test("renders the saved settings and a live announcement preview", () => {
  state.settings = settings;
  state.settingsError = null;
  state.labels = { labels: [], users: {} };
  const $ = render();
  expect($("input[type='checkbox']").attr("checked")).toBeDefined();
  expect($("textarea").val()).toBe("Server maintenance tonight");
  expect($("input[type='number']").val()).toBe("420");
  expect($(".site-banner.warning.preview").text()).toContain("Server maintenance tonight");
  expect(
    $("button")
      .filter((_, b) => $(b).text() === "Save settings")
      .attr("aria-disabled")
  ).toBe("true");
  expect($.text()).toContain("No tags have been created");
});

test("closed registrations and an empty announcement skip the banner", () => {
  state.settings = { ...settings, registrationsOpen: false, announcement: "", announcementTone: "info" };
  state.settingsError = null;
  const $ = render();
  expect($("input[type='checkbox']").attr("checked")).toBeUndefined();
  expect($("textarea").val()).toBe("");
  expect($(".site-banner").length).toBe(0);
  expect($.text()).toContain("Save settings");
});

test("settings errors surface without taking down the label editor", () => {
  state.settings = null;
  state.settingsError = Object.assign(new Error("Settings unavailable"), { status: 500 });
  state.labels = {
    labels: [{ id: 3, text: "Pioneer", icon: "star", color: "#ff0000" }],
    users: {},
  };
  const $ = render();
  expect($(".state.error").text()).toContain("Settings unavailable");
  expect($.text()).toContain("Available tags");
  expect($.text()).toContain("Pioneer");
  expect($.text()).toContain("Create a tag");
});
