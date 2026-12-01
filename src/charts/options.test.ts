import "../test-i18n";
import { expect, test } from "bun:test";
import type { ChartRequest } from "../../shared/charts";
import { settingsLines } from "./options";

const request = (overrides: Partial<ChartRequest> = {}): ChartRequest => ({
  username: "listener",
  kind: "albums",
  period: "all",
  from: null,
  to: null,
  width: 3,
  height: 3,
  titles: "titles",
  skip: false,
  rainbow: false,
  sfw: false,
  hideSingles: false,
  releaseFilter: "",
  artist: "",
  genres: [],
  censorArtists: "",
  censorAlbums: "",
  ...overrides,
});

test("reports nothing for a plain request", () => {
  expect(settingsLines(request())).toEqual([]);
});

test("reports a release year or decade", () => {
  expect(settingsLines(request({ releaseFilter: "1994" }))).toEqual(["Releases from 1994 only."]);
  expect(settingsLines(request({ releaseFilter: " 1990s " }))).toEqual(["Releases from the 1990s only."]);
});

test("ignores an invalid release filter", () => {
  expect(settingsLines(request({ releaseFilter: "1994-1999" }))).toEqual([]);
  expect(settingsLines(request({ releaseFilter: "1899" }))).toEqual([]);
});

test("ignores the release filter for artist charts", () => {
  expect(settingsLines(request({ kind: "artists", releaseFilter: "1994" }))).toEqual([]);
});

test("reports hidden singles only for album charts", () => {
  expect(settingsLines(request({ hideSingles: true }))).toEqual(["Hiding singles."]);
  expect(settingsLines(request({ kind: "artists", hideSingles: true }))).toEqual([]);
});

test("reports skipped artwork once, even when rainbow sorting is also on", () => {
  expect(settingsLines(request({ skip: true }))).toEqual(["Skipping albums without images."]);
  expect(settingsLines(request({ rainbow: true }))).toEqual(["Skipping albums without images.", "Rainbow sorted."]);
  expect(settingsLines(request({ skip: true, rainbow: true }))).toEqual([
    "Skipping albums without images.",
    "Rainbow sorted.",
  ]);
});

test("uses artist wording for skipped artwork and NSFW content", () => {
  expect(settingsLines(request({ kind: "artists", skip: true, sfw: true }))).toEqual([
    "Skipping artists without images.",
    "Skipping NSFW artists.",
  ]);
  expect(settingsLines(request({ sfw: true }))).toEqual(["Skipping NSFW albums."]);
});

test("reports disabled titles only for the none mode", () => {
  expect(settingsLines(request({ titles: "none" }))).toEqual(["Album titles disabled."]);
  expect(settingsLines(request({ kind: "artists", titles: "none" }))).toEqual(["Artist titles disabled."]);
  expect(settingsLines(request({ titles: "plays" }))).toEqual([]);
});

test("reports a trimmed artist filter only for albums", () => {
  expect(settingsLines(request({ artist: "  Björk  " }))).toEqual(["Only albums by Björk."]);
  expect(settingsLines(request({ artist: "   " }))).toEqual([]);
  expect(settingsLines(request({ kind: "artists", artist: "Björk" }))).toEqual([]);
});

test("joins genre filters with commas", () => {
  expect(settingsLines(request({ genres: ["jazz"] }))).toEqual(["Genres: jazz."]);
  expect(settingsLines(request({ genres: ["jazz", "soul", "funk"] }))).toEqual(["Genres: jazz, soul, funk."]);
});

test("keeps every album line in display order", () => {
  expect(
    settingsLines(
      request({
        releaseFilter: "1994",
        hideSingles: true,
        skip: true,
        sfw: true,
        titles: "none",
        artist: " Björk ",
        genres: ["jazz", "soul"],
        rainbow: true,
      })
    )
  ).toEqual([
    "Releases from 1994 only.",
    "Hiding singles.",
    "Skipping albums without images.",
    "Skipping NSFW albums.",
    "Album titles disabled.",
    "Only albums by Björk.",
    "Genres: jazz, soul.",
    "Rainbow sorted.",
  ]);
});

test("keeps every artist line in display order", () => {
  expect(
    settingsLines(
      request({
        kind: "artists",
        releaseFilter: "1994",
        hideSingles: true,
        skip: true,
        sfw: true,
        titles: "none",
        artist: "Björk",
        genres: ["jazz", "soul"],
        rainbow: true,
      })
    )
  ).toEqual([
    "Skipping artists without images.",
    "Skipping NSFW artists.",
    "Artist titles disabled.",
    "Genres: jazz, soul.",
    "Rainbow sorted.",
  ]);
});
