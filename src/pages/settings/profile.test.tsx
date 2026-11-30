import { afterAll, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { AuthContext, type Me } from "../../lib";
import * as lib from "../../lib";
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
  delete (globalThis as { window?: unknown }).window;
});

const { InviteSettings, ProfileSettings } = await import("./profile");

Object.assign(globalThis, { window: { EyeDropper: undefined } });

function render(node: ReactNode, me: Me = makeMe()) {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter>{node}</MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

test("hides invites until the invite link loads", () => {
  responses.delete("/invites/mine");
  expect(render(<InviteSettings />).text()).toBe("");
});

test("shows the invite link and invited count", () => {
  responses.set("/invites/mine", { link: "https://sonosphere.fm/invite/abc", invited: 4 });
  const $ = render(<InviteSettings />);
  expect($(".copy-value").text()).toContain("https://sonosphere.fm/invite/abc");
  expect($(".stat-value").text()).toBe("4");
});

test("offers upload controls when the profile has no images", () => {
  const $ = render(<ProfileSettings />, makeMe());
  expect($("input[maxlength='60']").attr("value")).toBe("Listener");
  expect($("input[maxlength='30']").attr("value")).toBe("they/them");
  expect($("body").text()).toContain(t("settings.country"));
  expect($("body").text()).toContain(t("settings.uploadPicture"));
  expect($("body").text()).not.toContain(t("settings.remove"));
  expect($("body").text()).toContain(t("settings.saveProfile"));
  expect($(".banner-preview").length).toBe(0);
});

test("shows change and remove actions plus the current banner", () => {
  const $ = render(
    <ProfileSettings />,
    makeMe({
      image: "a".repeat(32),
      banner: "b".repeat(32),
      links: [{ label: "Website", url: "https://example.com" }],
    })
  );
  expect($("body").text()).toContain(t("settings.changePicture"));
  expect($("body").text()).toContain(t("settings.removeBanner"));
  expect($(".banner-preview img").attr("src")).toBe(`/api/image/${"b".repeat(32)}`);
  expect($("input[aria-label='" + t("settings.linkLabelAria", { n: 1 }) + "']").attr("value")).toBe("Website");
  expect($("input[aria-label='" + t("settings.linkUrlAria", { n: 1 }) + "']").attr("value")).toBe(
    "https://example.com"
  );
});
