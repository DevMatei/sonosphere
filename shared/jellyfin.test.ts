import { describe, expect, test } from "bun:test";
import { jellyfinAlbumUrl, pickJellyfin } from "./jellyfin";

const song = (overrides: Record<string, unknown> = {}) => ({
  Id: "1",
  Name: "Song",
  Type: "Audio",
  Artists: ["The Artist"],
  ...overrides,
});

describe("pickJellyfin", () => {
  test("orders exact matches before partial ones", () => {
    const items = [
      song({ Id: "1", Name: "Other", Artists: ["Someone"] }),
      song({ Id: "2", Name: "Song (Remastered)", AlbumId: "al2" }),
      song({ Id: "3", Name: "Song Extended" }),
      song({ Id: "4", Name: "Song", Artists: ["The Artist Tribute"] }),
      song({ Id: "5", AlbumId: 6 }),
    ];

    expect(pickJellyfin(items, "The Artist", "Song")).toEqual([
      { id: "2", albumId: "al2" },
      { id: "5", albumId: "6" },
      { id: "3", albumId: null },
    ]);
  });

  test("deduplicates ids and keeps at most three matches", () => {
    const items = [song({ Id: "1" }), song({ Id: "1" }), song({ Id: "2" }), song({ Id: "3" }), song({ Id: "4" })];

    expect(pickJellyfin(items, "The Artist", "Song")).toEqual([
      { id: "1", albumId: null },
      { id: "2", albumId: null },
      { id: "3", albumId: null },
    ]);
  });

  test("skips non-audio items and items without an id", () => {
    const items = [
      null,
      "not an item",
      song({ Id: "", Name: "Song" }),
      song({ Id: "video", Type: "MusicVideo" }),
      song({ Id: "podcast", Type: "Podcast" }),
      song({ Id: "zero", Type: 0 }),
    ];

    expect(pickJellyfin(items, "The Artist", "Song")).toEqual([]);
  });

  test("accepts a single item and coerces ids and artists to text", () => {
    const item = { Id: 42, Name: "Song", Type: "Audio", Artists: [123, null], AlbumId: 7 };

    expect(pickJellyfin(item, "123", "Song")).toEqual([{ id: "42", albumId: "7" }]);
  });

  test("allows items without a type and falls back to the album artist", () => {
    const item = { Id: "7", Name: "Song", AlbumArtist: "The Artist", Artists: ["", null] };

    expect(pickJellyfin(item, "The Artist", "Song")).toEqual([{ id: "7", albumId: null }]);
  });

  test("returns nothing when the artist or title does not match", () => {
    expect(pickJellyfin([], "The Artist", "Song")).toEqual([]);
    expect(pickJellyfin(null, "The Artist", "Song")).toEqual([]);
    expect(pickJellyfin(song({ Name: "Other" }), "The Artist", "Song")).toEqual([]);
    expect(pickJellyfin(song({ Artists: ["Someone"] }), "The Artist", "Song")).toEqual([]);
  });
});

describe("jellyfinAlbumUrl", () => {
  test("links an album in the web interface", () => {
    expect(jellyfinAlbumUrl("https://media.example.com", "al 1/2")).toBe(
      "https://media.example.com/web/index.html#!/details?id=al%201%2F2"
    );
    expect(jellyfinAlbumUrl("https://media.example.com/jellyfin", "al1")).toBe(
      "https://media.example.com/jellyfin/web/index.html#!/details?id=al1"
    );
  });

  test("falls back to the web home page without an album id", () => {
    expect(jellyfinAlbumUrl("https://media.example.com", null)).toBe("https://media.example.com/web/index.html");
    expect(jellyfinAlbumUrl("https://media.example.com", "")).toBe("https://media.example.com/web/index.html");
  });
});
