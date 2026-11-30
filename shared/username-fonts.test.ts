import { expect, test } from "bun:test";
import { USERNAME_FONTS, isUsernameFont } from "./username-fonts";

test("accepts every catalogued font id", () => {
  for (const font of USERNAME_FONTS) {
    expect(isUsernameFont(font.id)).toBe(true);
  }
});

test("rejects values that are not catalogued font ids", () => {
  for (const value of ["", "inter ", "Inter", "not-a-font", "defaults", null, undefined, 0, true, {}, []]) {
    expect(isUsernameFont(value)).toBe(false);
  }
});

test("catalogued font ids are unique", () => {
  const ids = USERNAME_FONTS.map((font) => font.id);
  expect(new Set(ids).size).toBe(ids.length);
});

test("only the site default lacks a font family", () => {
  expect(USERNAME_FONTS[0]).toEqual({ id: "default", label: "Site default", family: null });
  expect(USERNAME_FONTS.slice(1).every((font) => typeof font.family === "string" && font.family.length > 0)).toBe(true);
});

test("hosted fonts declare a url and format", () => {
  const hosted = USERNAME_FONTS.filter((font) => "url" in font);
  expect(hosted.length).toBeGreaterThan(0);
  for (const font of hosted) {
    expect(font.url).toStartWith("https://fonts.sad.ovh/fonts/");
    expect(["truetype", "opentype"]).toContain(font.format);
  }
});
