import { describe, expect, test } from "bun:test";
import { SUBSONIC_CLIENT, SUBSONIC_VERSION, albumWebUrl, pickSongs } from "./subsonic";

const song = (overrides: Record<string, unknown> = {}) => ({
  id: "1",
  title: "Song",
  artist: "The Artist",
  ...overrides,
});

describe("pickSongs", () => {
  test("orders exact matches before partial ones", () => {
    const songs = [
      song({ id: "1", title: "Other", artist: "Someone", albumId: "x" }),
      song({ id: "2", title: "Song (Remastered)", albumId: "al2" }),
      song({ id: "3", title: "Song Extended" }),
      song({ id: "4", artist: "The Artist Tribute" }),
      song({ id: "5", albumId: 6 }),
      song({ id: "2", title: "Song (Remastered)", albumId: "al2" }),
    ];

    expect(pickSongs(songs, "The Artist", "Song")).toEqual([
      { id: "2", albumId: "al2" },
      { id: "5", albumId: "6" },
      { id: "3", albumId: null },
    ]);
  });

  test("skips videos, non-song types, and items without an id", () => {
    const songs = [
      song({ id: "video", isVideo: true }),
      song({ id: "podcast", type: "podcast" }),
      song({ id: "video-type", type: "video" }),
      song({ id: "" }),
      { title: "Song", artist: "The Artist" },
      song({ id: "music", type: "music" }),
      song({ id: "song", type: "song" }),
    ];

    expect(pickSongs(songs, "The Artist", "Song")).toEqual([
      { id: "music", albumId: null },
      { id: "song", albumId: null },
    ]);
  });

  test("accepts a single song and coerces numeric fields to text", () => {
    expect(pickSongs({ id: 7, title: "Song", artist: 100, albumId: 8 }, "100", "Song")).toEqual([
      { id: "7", albumId: "8" },
    ]);
  });

  test("returns nothing when the artist or title does not match", () => {
    expect(pickSongs([], "The Artist", "Song")).toEqual([]);
    expect(pickSongs(null, "The Artist", "Song")).toEqual([]);
    expect(pickSongs(song({ title: "Other" }), "The Artist", "Song")).toEqual([]);
    expect(pickSongs(song({ artist: "Someone" }), "The Artist", "Song")).toEqual([]);
  });
});

describe("albumWebUrl", () => {
  test("links an album in the Navidrome interface", () => {
    expect(albumWebUrl("https://music.example.com", "navidrome", "al 1")).toBe(
      "https://music.example.com/app/#/album/al%201/show"
    );
    expect(albumWebUrl("https://music.example.com/music", "Navidrome", "al1")).toBe(
      "https://music.example.com/music/app/#/album/al1/show"
    );
  });

  test("falls back to the server when the web route is unknown", () => {
    expect(albumWebUrl("https://music.example.com", "gonic", "al1")).toBe("https://music.example.com");
    expect(albumWebUrl("https://music.example.com", "navidrome", null)).toBe("https://music.example.com");
    expect(albumWebUrl("https://music.example.com", "navidrome", "")).toBe("https://music.example.com");
  });
});

test("advertises the implemented Subsonic API version and client", () => {
  expect(SUBSONIC_VERSION).toBe("1.16.1");
  expect(SUBSONIC_CLIENT).toBe("Sonosphere");
});
