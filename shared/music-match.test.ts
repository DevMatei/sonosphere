import { expect, test } from "bun:test";
import { loose, pickMatches, score } from "./music-match";

const candidate = (id: string, title: string, artist: string, albumId: string | null = null) => ({
  id,
  title,
  artist,
  albumId,
});

test("loose folds accents, case and punctuation", () => {
  expect(loose("Björk")).toBe("bjork");
  expect(loose("MOTÖRHEAD")).toBe("motorhead");
  expect(loose("  AC/DC  ")).toBe("ac dc");
  expect(loose("坂本龍一")).toBe("坂本龍一");
});

test("loose drops parenthesised and bracketed suffixes", () => {
  expect(loose("Song (Remastered 2011)")).toBe("song");
  expect(loose("Song [Bonus Track]")).toBe("song");
  expect(loose("Song (Live) [Remastered]")).toBe("song");
  expect(loose("(Intro) Song")).toBe("song");
});

test("loose keeps an unclosed bracket as words", () => {
  expect(loose("Song (Live")).toBe("song live");
});

test("loose returns an empty string for blank input", () => {
  expect(loose("")).toBe("");
  expect(loose("   ")).toBe("");
  expect(loose("()")).toBe("");
});

test("score ranks exact matches above partial ones", () => {
  expect(score("radiohead", "radiohead")).toBe(2);
  expect(score("radiohead", "radiohead live")).toBe(1);
  expect(score("ok computer", "computer")).toBe(1);
  expect(score("radiohead", "coldplay")).toBe(0);
});

test("score is case-sensitive and treats empty strings as no match", () => {
  expect(score("Radiohead", "radiohead")).toBe(0);
  expect(score("", "")).toBe(0);
  expect(score("", "radiohead")).toBe(0);
  expect(score("radiohead", "")).toBe(0);
});

test("pickMatches requires both the artist and the title to match", () => {
  const candidates = [
    candidate("title-only", "Creep", "Coldplay"),
    candidate("artist-only", "Yellow", "Radiohead"),
    candidate("both", "Creep", "Radiohead", "album-1"),
  ];
  expect(pickMatches(candidates, "Radiohead", "Creep")).toEqual([{ id: "both", albumId: "album-1" }]);
});

test("pickMatches normalises case, accents, punctuation and suffixes", () => {
  const candidates = [candidate("1", "Jóga (Live)", "BJÖRK")];
  expect(pickMatches(candidates, "bjork", "joga")).toEqual([{ id: "1", albumId: null }]);
});

test("pickMatches prefers stronger matches and keeps candidate order on ties", () => {
  const candidates = [
    candidate("partial", "Creep Acoustic", "Radiohead Tribute"),
    candidate("exact-a", "Creep", "Radiohead", "a"),
    candidate("exact-b", "creep", "RADIOHEAD", "b"),
    candidate("wrong-artist", "Creep", "Coldplay"),
  ];
  expect(pickMatches(candidates, "Radiohead", "Creep")).toEqual([
    { id: "exact-a", albumId: "a" },
    { id: "exact-b", albumId: "b" },
    { id: "partial", albumId: null },
  ]);
});

test("pickMatches returns at most three unique songs", () => {
  const candidates = ["a", "b", "c", "d", "e"].map((id) => candidate(id, "Song", "Artist"));
  candidates.splice(1, 0, candidate("a", "Song", "Artist", "duplicate"));
  expect(pickMatches(candidates, "Artist", "Song")).toEqual([
    { id: "a", albumId: null },
    { id: "b", albumId: null },
    { id: "c", albumId: null },
  ]);
});

test("pickMatches keeps the strongest duplicate", () => {
  const candidates = [
    candidate("same", "Song Live", "Artist", "partial"),
    candidate("same", "Song", "Artist", "exact"),
  ];
  expect(pickMatches(candidates, "Artist", "Song")).toEqual([{ id: "same", albumId: "exact" }]);
});

test("pickMatches returns nothing for empty input or an empty artist or title", () => {
  const candidates = [candidate("1", "Song", "Artist")];
  expect(pickMatches(candidates, "", "Song")).toEqual([]);
  expect(pickMatches(candidates, "Artist", "")).toEqual([]);
  expect(pickMatches([], "Artist", "Song")).toEqual([]);
});
