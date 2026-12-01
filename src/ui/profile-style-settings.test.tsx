import "../test-i18n";
import { beforeAll, expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { AuthContext } from "../lib";
import type { Me } from "../../shared/auth";
import type { UsernameFont } from "../../shared/username-fonts";
import { ProfileStyleSettings } from "./profile-style-settings";

beforeAll(() => {
  (globalThis as unknown as Record<string, unknown>).window = {};
});

const me = {
  id: 1,
  username: "owner",
  usernameFont: "default",
  cosmetics: [],
  image: "avatar.jpg",
  banner: "banner.jpg",
} as unknown as Me;

const base: { usernameFont: UsernameFont; profileAccent: string | null; profileAccentEnd: string | null } = {
  usernameFont: "default",
  profileAccent: null,
  profileAccentEnd: null,
};

function render(value = base, disabled = false) {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter>
          <ProfileStyleSettings value={value} onChange={() => {}} disabled={disabled} />
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

test("the default style previews the profile with the site palette", () => {
  const $ = render();
  const preview = $(".profile-theme.style-preview");
  expect(preview.attr("aria-label")).toBe("Profile preview");
  expect(preview.attr("data-profile-accent")).toBeUndefined();
  expect(preview.attr("style")).toBeUndefined();
  expect(preview.text()).toContain("owner");
  expect(preview.text()).toContain("120 scrobbles");
  expect($("fieldset.style-settings").is("[disabled]")).toBe(false);
  expect(
    $("button[aria-pressed]")
      .map((_, b) => $(b).text())
      .get()
  ).toEqual(["Site default", "Solid accent", "Gradient"]);
  expect($(".style-field").length).toBe(1);
  expect($("button").filter((_, b) => $(b).text() === "From avatar").length).toBe(0);
});

test("a solid accent shows one color field and tints the preview", () => {
  const $ = render({ ...base, profileAccent: "#2438d6" });
  expect($(".profile-theme.style-preview").attr("data-profile-accent")).toBe("custom");
  expect($(".profile-theme.style-preview").attr("style")).toContain("--profile-accent");
  expect($("button[aria-pressed='true']").text()).toBe("Solid accent");
  expect(
    $(".style-field")
      .map((_, f) => $(f).find("> span").first().text())
      .get()
  ).toEqual(["Color style", "Accent"]);
  expect($("button").filter((_, b) => $(b).text() === "From avatar").length).toBe(1);
  expect($("button").filter((_, b) => $(b).text() === "From banner").length).toBe(1);
});

test("a gradient adds a second color field", () => {
  const $ = render({ ...base, profileAccent: "#2438d6", profileAccentEnd: "#b43688" });
  expect($("button[aria-pressed='true']").text()).toBe("Gradient");
  expect(
    $(".style-field")
      .map((_, f) => $(f).find("> span").first().text())
      .get()
  ).toEqual(["Color style", "Accent", "Second color"]);
  expect($(".style-preview").attr("style")).toContain("--profile-accent-end");
});

test("disabled settings keep the preview but disable the whole fieldset", () => {
  const $ = render({ ...base, profileAccent: "#2438d6" }, true);
  expect($("fieldset.style-settings").is("[disabled]")).toBe(true);
  expect($("fieldset.style-settings button").filter((_, b) => $(b).text() === "From avatar").length).toBe(1);
  expect($(".style-preview-name").length).toBe(1);
});
