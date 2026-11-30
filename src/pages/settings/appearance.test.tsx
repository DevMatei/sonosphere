import { afterAll, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import type { Me } from "../../lib";
import { AuthContext } from "../../lib";
import * as lib from "../../lib";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { t } from "../../i18n";
import { makeMe } from "../test-fixtures";

const actualLib = { ...lib };
const useApi = <T,>() => ({
  data: null as T | null,
  error: null,
  loading: false,
  reload: () => {},
  setData: () => {},
});

mock.module("../../lib", () => ({ ...actualLib, useApi }));
afterAll(() => {
  mock.module("../../lib", () => actualLib);
});

const { AppearanceSettings } = await import("./appearance");

function render(me: Me = makeMe()) {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter>
          <AppearanceSettings />
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

test("marks the active theme and offers the automatic option", () => {
  const $ = render(makeMe({ theme: "dark" }));
  const theme = $(".theme-pick[aria-label='" + t("settings.theme") + "']");
  expect(
    theme
      .find("button")
      .map((_, el) => $(el).text())
      .get()
  ).toEqual([t("settings.themeLight"), t("settings.themeAutomatic"), t("settings.themeDark")]);
  expect(theme.find("button[aria-pressed='true']").text()).toBe(t("settings.themeDark"));
  expect(theme.find("button[aria-pressed='false']").length).toBe(2);
  expect($(".section h2").first().text()).toBe(t("settings.appearance"));
});

test("reflects the account-wide profile theme switch", () => {
  const off = render(makeMe({ useProfileTheme: false }));
  expect(off("[role=checkbox]").attr("aria-checked")).toBe("false");
  expect(off("[role=checkbox]").text()).toContain(t("settings.useProfileTheme"));
  expect(off("[role=checkbox] svg").length).toBe(0);

  const on = render(makeMe({ useProfileTheme: true }));
  expect(on("[role=checkbox]").attr("aria-checked")).toBe("true");
  expect(on("[role=checkbox] svg").length).toBe(1);
});

test("keeps the cosmetics section visible while its state loads", () => {
  const $ = render();
  expect(
    $(".section h2")
      .map((_, el) => $(el).text())
      .get()
  ).toContain(t("settings.cosmetics"));
  expect($(".cos-settings").length).toBe(0);
});
