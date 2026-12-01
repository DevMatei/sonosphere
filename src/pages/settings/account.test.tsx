import "../../test-i18n";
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

const { AccountSettings } = await import("./account");

function render(me: Me = makeMe(), path = "/settings/account") {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter initialEntries={[path]}>
          <AccountSettings />
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

beforeEach(() => {
  responses.clear();
});

test("shows a confirmed email and the existing-password controls", () => {
  const me = makeMe();
  const $ = render(me);
  expect($("input[type=email]").attr("value")).toBe(me.email);
  expect($("body").text()).toContain(t("settings.emailConfirmed", { email: me.email }));
  expect($("input[type=password]").length).toBe(3);
  expect($("body").text()).toContain(t("settings.changePassword"));
  expect(
    $("button")
      .filter((_, el) => $(el).text().includes(t("settings.deleteMyAccount")))
      .attr("aria-disabled")
  ).toBeUndefined();
  expect(
    $(".section h2")
      .map((_, el) => $(el).text())
      .get()
  ).toContain(t("settings.email"));
});

test("offers verification, a pending address and password setup for an OAuth-only account", () => {
  const me = makeMe({ emailVerified: false, hasPassword: false, pendingEmail: "new@example.com" });
  const $ = render(me);
  expect($("body").text()).toContain(t("settings.emailNotConfirmed", { email: me.email }));
  expect($("body").text()).toContain(t("settings.sendLinkAgain"));
  expect($("body").text()).toContain(t("settings.emailPending", { email: "new@example.com" }));
  expect($("input[type=password]").length).toBe(1);
  expect($("body").text()).not.toContain(t("settings.currentPassword"));
  expect($("body").text()).toContain(t("settings.setPassword"));
  expect($("a[href='/settings/account']").length).toBeGreaterThan(0);
  expect(
    $("button")
      .filter((_, el) => $(el).text().includes(t("settings.deleteMyAccount")))
      .attr("aria-disabled")
  ).toBe("true");
});

test("lists connected and available sign-in methods", () => {
  responses.set("/me/logins", {
    hasPassword: false,
    providers: [
      { id: "discord", label: "Discord", connected: { name: "Listener", since: 1700000000 } },
      { id: "google", label: "Google", connected: null },
    ],
  });
  const $ = render(makeMe({ hasPassword: false }));
  expect($(".oauth-row").length).toBe(2);
  expect($(".oauth-row").first().text()).toContain("Discord");
  expect($(".oauth-row").first().text()).toContain("Listener");
  expect($(".oauth-row").first().text()).not.toContain(t("settings.loginNotConnected"));
  expect($(".oauth-row").last().text()).toContain(t("settings.loginNotConnected"));
  const disconnect = $("button").filter((_, el) => $(el).text().includes(t("settings.disconnect")));
  expect(disconnect.attr("aria-disabled")).toBe("true");
  expect($("a[href='#account-password']").text()).toBe(t("settings.setPasswordFirst"));
  expect(
    $("a")
      .filter((_, el) => $(el).text().includes(t("settings.connect")))
      .attr("href")
  ).toBe("/api/auth/oauth/google/start?intent=link");
});

test("reports a linked provider once the round trip returns", () => {
  responses.set("/me/logins", {
    hasPassword: true,
    providers: [{ id: "discord", label: "Discord", connected: null }],
  });
  const $ = render(makeMe(), "/settings/account?linked=discord");
  expect($(".form-ok").text()).toBe(t("settings.linkedOk"));
});

test("shows an OAuth error instead of the linked confirmation", () => {
  responses.set("/me/logins", {
    hasPassword: true,
    providers: [{ id: "discord", label: "Discord", connected: null }],
  });
  const $ = render(makeMe(), "/settings/account?oauth=expired&linked=discord");
  expect($("[role=alert]").text()).toBe(t("auth.oauthExpired"));
  expect($(".form-ok").length).toBe(0);
});
