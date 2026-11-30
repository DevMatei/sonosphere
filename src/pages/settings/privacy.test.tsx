import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import type { Me } from "../../lib";
import { AuthContext } from "../../lib";
import * as lib from "../../lib";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { t } from "../../i18n";
import { makeMe } from "../test-fixtures";

const responses = new Map<string, unknown>();
const failures = new Map<string, Error>();
const actualLib = { ...lib };
const useApi = <T,>(path: string | null) => ({
  data: (path ? (responses.get(path) ?? null) : null) as T | null,
  error: (path ? (failures.get(path) ?? null) : null) as (Error & { status?: number }) | null,
  loading: false,
  reload: () => {},
  setData: () => {},
});

mock.module("../../lib", () => ({ ...actualLib, useApi }));
afterAll(() => {
  mock.module("../../lib", () => actualLib);
});

const { PrivacySettings } = await import("./privacy");

function render(me: Me = makeMe()) {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter>
          <PrivacySettings />
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

const checkbox = ($: ReturnType<typeof load>, title: string) => $("input[type=checkbox][aria-label='" + title + "']");

beforeEach(() => {
  responses.clear();
  failures.clear();
});

test("maps the privacy toggles to the current account", () => {
  const $ = render(makeMe({ hideRecent: false, privateListening: false, shoutsEnabled: true }));
  expect(checkbox($, t("settings.hideRecent")).attr("checked")).toBeUndefined();
  expect(checkbox($, t("settings.privateListening")).attr("checked")).toBeUndefined();
  expect(checkbox($, t("settings.shoutsEnabled")).attr("checked")).toBeDefined();
  expect($("input[type=checkbox][aria-disabled='true']").length).toBe(0);
  expect($("body").text()).toContain(t("settings.dmPolicy"));
});

test("locks hidden recents while private listening is on", () => {
  const $ = render(makeMe({ hideRecent: false, privateListening: true }));
  const hidden = checkbox($, t("settings.hideRecent"));
  expect(hidden.attr("checked")).toBeDefined();
  expect(hidden.attr("aria-disabled")).toBe("true");
  expect(checkbox($, t("settings.privateListening")).attr("checked")).toBeDefined();
});

test("says when nothing is blocked", () => {
  responses.set("/blocks", { items: [] });
  const $ = render();
  expect($(".section h2").last().text()).toBe(t("settings.blockedUsers"));
  expect($("body").text()).toContain(t("settings.noBlocks"));
  expect($(".userlist").length).toBe(0);
});

test("lists blocked accounts with an unblock action", () => {
  responses.set("/blocks", {
    items: [
      {
        id: 4,
        username: "blocked",
        realname: "Blocked User",
        country: "DE",
        image: null,
        blockedAt: 1700000000,
      },
    ],
  });
  const $ = render();
  expect($("a[href='/user/blocked']").text()).toBe("blocked");
  expect($("body").text()).toContain("Blocked User");
  expect($("body").text()).toContain(t("settings.unblock"));
});

test("surfaces a failed blocked-users request", () => {
  const error = Object.assign(new Error("Nope"), { status: 500 });
  failures.set("/blocks", error);
  const $ = render();
  expect($(".state.error").text()).toContain(t("common.somethingWrong"));
  expect($(".state.error").text()).toContain("Nope");
  expect($("body").text()).not.toContain(t("settings.noBlocks"));
});
