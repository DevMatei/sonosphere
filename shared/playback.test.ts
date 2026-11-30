import { expect, test } from "bun:test";
import { isPlaybackSource, parsePlaybackOrder, PLAYBACK_SOURCES } from "./playback";

test("keeps the saved order and appends missing sources", () => {
  expect(parsePlaybackOrder("spotify,youtube")).toEqual(["spotify", "youtube", "music"]);
  expect(parsePlaybackOrder("music,spotify,youtube")).toEqual(["music", "spotify", "youtube"]);
});

test("uses the default order for empty or unknown input", () => {
  expect(parsePlaybackOrder("")).toEqual(["youtube", "music", "spotify"]);
  expect(parsePlaybackOrder("bogus")).toEqual(["youtube", "music", "spotify"]);
  expect(parsePlaybackOrder(",,,")).toEqual(["youtube", "music", "spotify"]);
});

test("drops duplicates and unknown entries in place", () => {
  expect(parsePlaybackOrder("spotify,spotify,music,spotify")).toEqual(["spotify", "music", "youtube"]);
  expect(parsePlaybackOrder("music, shoutcast, youtube")).toEqual(["music", "youtube", "spotify"]);
  expect(parsePlaybackOrder(" youtube,spotify")).toEqual(["spotify", "youtube", "music"]);
});

test("recognises only the supported playback sources", () => {
  expect(PLAYBACK_SOURCES).toEqual(["youtube", "music", "spotify"]);
  for (const source of PLAYBACK_SOURCES) {
    expect(isPlaybackSource(source)).toBe(true);
  }
  for (const value of ["YouTube", "youtube ", "", null, undefined, 7, {}, ["youtube"]]) {
    expect(isPlaybackSource(value)).toBe(false);
  }
});
