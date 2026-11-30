import { expect, test } from "bun:test";
import { isMusicKind, MUSIC_KINDS } from "./music";

test("recognises the supported music server kinds", () => {
  expect(MUSIC_KINDS).toEqual(["subsonic", "jellyfin"]);
  for (const kind of MUSIC_KINDS) {
    expect(isMusicKind(kind)).toBe(true);
  }
});

test("rejects case variants and non-string values", () => {
  for (const value of ["Subsonic", "jellyfin ", "", null, undefined, 0, true, {}, [], ["subsonic"]]) {
    expect(isMusicKind(value)).toBe(false);
  }
});
