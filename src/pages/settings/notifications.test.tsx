import "../../test-i18n";
import { afterEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import type { Me } from "../../lib";
import { AuthContext } from "../../lib";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { t } from "../../i18n";
import { makeMe } from "../test-fixtures";
const base = await import("../../ui/base");
let busy = false;
const useAction = mock((_options?: { immediate?: boolean }) => ({
  busy,
  note: null,
  error: "",
  run: async () => {},
}));
mock.module("../../ui/base", () => ({ ...base, useAction }));
const { NotificationSettings } = await import("./notifications");

afterEach(() => {
  busy = false;
  useAction.mockClear();
});

function render(me: Me) {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter>
          <NotificationSettings />
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

test("reflects the popup, digest and muted email preferences", () => {
  const $ = render(makeMe({ emailNotify: "daily", emailMuted: ["shout"], notifyPopups: true }));
  const checks = $("input[type=checkbox]");
  expect(checks.length).toBe(5);
  expect(checks.first().attr("checked")).toBeDefined();
  expect(
    checks
      .slice(1)
      .map((_, el) => $(el).attr("checked") !== undefined)
      .get()
  ).toEqual([true, false, true, true]);
  expect($("body").text()).toContain(t("settings.digestDaily"));
  expect($("body").text()).not.toContain(t("settings.digestWeekly"));
  expect($("a[href='/settings/account']").length).toBe(0);
});

test("disables every kind and hides digest copy when email is off", () => {
  const $ = render(makeMe({ emailNotify: "off", emailMuted: [], notifyPopups: false }));
  const checks = $("input[type=checkbox]");
  expect(checks.first().attr("checked")).toBeUndefined();
  checks.slice(1).each((_, el) => {
    expect($(el).attr("checked")).toBeUndefined();
    expect($(el).attr("aria-disabled")).toBe("true");
  });
  expect($("body").text()).not.toContain(t("settings.digestDaily"));
  expect($("body").text()).not.toContain(t("settings.digestWeekly"));
});

test("sends unconfirmed accounts to the account tab", () => {
  const $ = render(makeMe({ emailVerified: false, email: "waiting@example.com" }));
  expect($("body").text()).toContain("waiting@example.com");
  expect($("a[href='/settings/account']").text()).toBe(t("settings.tabAccount"));
  expect($(".section h2").first().text()).toBe(t("settings.onScreenAlerts"));
});

test("immediately blocks every preference control while a save is pending", () => {
  busy = true;
  const $ = render(makeMe({ emailNotify: "daily" }));
  expect(useAction).toHaveBeenCalledWith({ immediate: true });
  const controls = $("input[type=checkbox], button[role=combobox]");
  expect(controls.length).toBe(6);
  controls.each((_, el) => {
    expect($(el).attr("aria-disabled")).toBe("true");
  });
});

test("enables all preferences again after a save finishes", () => {
  const $ = render(makeMe({ emailNotify: "daily" }));
  $("input[type=checkbox], button[role=combobox]").each((_, el) => {
    expect($(el).attr("aria-disabled")).not.toBe("true");
  });
});
