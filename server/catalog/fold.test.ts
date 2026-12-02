import { expect, test } from "bun:test";
import { foldVersions, songKey } from "./fold";

test("version, featuring and remaster suffixes are the same song", () => {
  const key = songKey("Beat It");
  for (const title of [
    "Beat It - Single Version",
    "Beat It (Album Version)",
    "Beat It (2008 Remaster)",
    "Beat It - Remastered 2015",
    "Beat It (feat. Eddie Van Halen)",
    "Beat It (with Eddie Van Halen) [Radio Edit]",
    "beat it!",
  ]) {
    expect(songKey(title)).toBe(key);
  }
});

test("remixes, live takes and demos stay separate songs", () => {
  const key = songKey("Beat It");
  for (const title of ["Beat It (Remix)", "Beat It - Live", "Beat It (Demo)", "Beat It (Instrumental)"]) {
    expect(songKey(title)).not.toBe(key);
  }
  expect(songKey("(Album Version)")).not.toBe("");
});

const row = (position: number, title: string, listeners: number, playcount = listeners * 3, duration = 200) => ({
  position,
  title,
  duration,
  listeners,
  playcount,
});

test("an album shows each song once, under its most listened version", () => {
  const folded = foldVersions([
    row(1, "Beat It", 35),
    row(2, "Baby Be Mine (Album Version)", 1),
    row(3, "Human Nature", 25),
    row(4, "Baby Be Mine", 15),
    row(5, "The Girl Is Mine (with Paul McCartney)", 11),
    row(6, "The Girl Is Mine", 8),
    row(7, "The Girl Is Mine (feat. Paul McCartney)", 2, 2, 0),
    row(8, "Beat It - Single Version", 3),
  ]);

  expect(folded.map((r) => [r.position, r.title, r.listeners])).toEqual([
    [1, "Beat It", 38],
    [2, "Baby Be Mine", 16],
    [3, "Human Nature", 25],
    [4, "The Girl Is Mine (with Paul McCartney)", 21],
  ]);
  expect(folded[3].playcount).toBe(11 * 3 + 8 * 3 + 2);
});

test("a folded song keeps a known length", () => {
  const [song] = foldVersions([row(1, "Song", 5, 5, 0), row(2, "Song (Album Version)", 1, 1, 180)]);
  expect([song.title, song.duration]).toEqual(["Song", 180]);
});
