import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { AuthContext } from "../lib";
import { PersonalShellTheme, ProfileShellTheme, profileAccentStyle } from "./profile-accent";

const style = (user: Parameters<typeof profileAccentStyle>[0]) =>
  profileAccentStyle(user) as Record<string, string> | undefined;

test("an absent or invalid accent leaves the site palette alone", () => {
  expect(profileAccentStyle({})).toBeUndefined();
  expect(profileAccentStyle({ profileAccent: null })).toBeUndefined();
  expect(profileAccentStyle({ profileAccent: "rebeccapurple" })).toBeUndefined();
  expect(profileAccentStyle({ profileAccent: "#12345" })).toBeUndefined();
});

test("a solid accent derives every profile custom property", () => {
  const css = style({ profileAccent: "#3366cc" })!;
  expect(css["--profile-accent"]).toContain("#3366cc");
  expect(css["--profile-accent-raw"]).toBe("#3366cc");
  expect(css["--profile-accent-end"]).toContain("#3366cc");
  expect(css["--profile-zebra"]).toBe("#3366cc0d");
  expect(css["--profile-wash"]).toBe("#3366cc1f");
  expect(css["--profile-chart"]).toStartWith("linear-gradient(90deg, ");
  expect(css["--profile-page"]).toContain("linear-gradient(110deg, light-dark(");
  expect(css["--profile-text"]).toStartWith("light-dark(");
  expect(Object.keys(css).every((key) => key.startsWith("--profile-"))).toBe(true);
});

test("a gradient uses both ends and ignores an invalid end", () => {
  const gradient = style({ profileAccent: "#112233", profileAccentEnd: "#aabbcc" })!;
  expect(gradient["--profile-accent-end"]).toContain("#aabbcc");
  expect(gradient["--profile-page"]).toContain("light-dark(#e2e3df, #101113)");
  expect(gradient["--profile-page"]).toContain("light-dark(#f5f5f2, #17181a)");
  const fallback = style({ profileAccent: "#112233", profileAccentEnd: "nope" })!;
  expect(fallback["--profile-accent-end"]).toContain("#112233");
  expect(fallback["--profile-page"]).toBe(style({ profileAccent: "#112233" })!["--profile-page"]);
});

test("very dark accents get lifted for dark surfaces but keep the raw value", () => {
  const css = style({ profileAccent: "#010101" })!;
  expect(css["--profile-accent-raw"]).toBe("#010101");
  expect(css["--profile-accent"]).toContain("light-dark(#010101, ");
  expect(css["--profile-accent"]).not.toBe("light-dark(#010101, #010101)");
});

test("theme components render no markup and tolerate a mismatched profile route", () => {
  const me = { id: 1, username: "owner", useProfileTheme: true, profileAccent: "#3366cc" };
  expect(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me: me as never, setMe: () => {}, refresh: () => {} }}>
        <PersonalShellTheme />
      </AuthContext.Provider>
    )
  ).toBe("");
  expect(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={["/user/someone"]}>
        <ProfileShellTheme user={{ username: "owner", profileAccent: "#3366cc" }} name="someone" />
      </MemoryRouter>
    )
  ).toBe("");
});
