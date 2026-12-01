import { expect, test } from "bun:test";
import { PLAYLIST_MAX, readPlaylistCsv, writePlaylistCsv } from "./playlist-csv";

test("playlist CSV round-trips quotes, commas, line breaks, and spreadsheet escapes in order", () => {
  const tracks = [
    { artist: 'A, "B"', title: "Side 1\nSide 2" },
    { artist: "=Band", title: "'Song" },
    { artist: "=Band", title: "'Song" },
  ];
  const csv = writePlaylistCsv(tracks);
  expect(csv).toContain(`"'=Band","''Song"`);
  expect(readPlaylistCsv(csv)).toEqual({ rows: tracks.map((track, i) => ({ ...track, row: i + 2 })) });
});

test("playlist CSV keeps incomplete rows and accepts BOM and reordered headers", () => {
  expect(readPlaylistCsv("\uFEFFTitle,album,Artist\r\nSong,LP,\r\n\r\n,,")).toEqual({
    rows: [
      { row: 2, artist: "", title: "Song" },
      { row: 4, artist: "", title: "" },
    ],
  });
});

test("playlist CSV rejects missing columns, malformed quotes, and oversized playlists", () => {
  expect(readPlaylistCsv("artist,album\na,b").error).toBe("playlistCsvInvalid");
  expect(readPlaylistCsv('artist,track\na,"b').error).toBe("playlistCsvInvalid");
  expect(readPlaylistCsv(`artist,track\n${"a,b\n".repeat(PLAYLIST_MAX + 1)}`).error).toBe("playlistFull");
});
