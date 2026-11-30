import { afterEach, expect, spyOn, test } from "bun:test";
import type { JellyfinAuth } from "../shared/jellyfin";
import type { SubsonicAuth } from "../shared/subsonic";
import { musicAlbumUrl, musicCoverUrl, musicDirectAllowed, musicMatches, musicStreamUrl } from "./music";

const subsonic: SubsonicAuth = {
  kind: "subsonic",
  base: "https://music.example",
  username: "listener",
  name: "Navidrome",
  token: "abc123",
  salt: "salt",
  direct: false,
};

const jellyfin: JellyfinAuth = {
  kind: "jellyfin",
  base: "https://jelly.example",
  userId: "user id",
  token: "tok/en",
  deviceId: "device",
  name: "Jellyfin",
};

let fetchMock: ReturnType<typeof spyOn> | undefined;
afterEach(() => {
  fetchMock?.mockRestore();
  fetchMock = undefined;
});

test("direct playback follows the Subsonic setting and is always allowed for Jellyfin", () => {
  expect(musicDirectAllowed(subsonic)).toBe(false);
  expect(musicDirectAllowed({ ...subsonic, direct: true })).toBe(true);
  expect(musicDirectAllowed(jellyfin)).toBe(true);
});

test("matches tracks through the Subsonic search endpoint", async () => {
  fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({
      "subsonic-response": {
        status: "ok",
        searchResult3: { song: [{ id: "song 1", title: "Track", artist: "Artist" }] },
      },
    })
  );
  expect(await musicMatches(subsonic, "Artist", "Track")).toEqual([{ id: "song 1", albumId: null }]);
  const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
  expect(url.pathname).toBe("/rest/search3.view");
  expect(url.searchParams.get("query")).toBe("Artist Track");
  expect(url.searchParams.get("u")).toBe("listener");
});

test("matches tracks through the Jellyfin items endpoint", async () => {
  fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({
      Items: [{ Id: "song-2", Name: "Track", Artists: ["Artist"], AlbumId: "album-1" }],
    })
  );
  expect(await musicMatches(jellyfin, "Artist", "Track")).toEqual([{ id: "song-2", albumId: "album-1" }]);
  const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
  expect(url.pathname).toBe("/Items");
  expect(url.searchParams.get("searchTerm")).toBe("Artist Track");
  expect(url.searchParams.get("api_key")).toBe("tok/en");
});

test("builds the source-specific stream URLs", () => {
  const subsonicStream = new URL(musicStreamUrl(subsonic, "id/with space"));
  expect(subsonicStream.pathname).toBe("/rest/stream.view");
  expect(subsonicStream.searchParams.get("id")).toBe("id/with space");
  expect(subsonicStream.searchParams.get("t")).toBe("abc123");

  const jellyfinStream = new URL(musicStreamUrl(jellyfin, "id/with space"));
  expect(jellyfinStream.pathname).toBe("/Audio/id%2Fwith%20space/stream");
  expect(jellyfinStream.searchParams.get("static")).toBe("true");
  expect(jellyfinStream.searchParams.get("api_key")).toBe("tok/en");
});

test("builds album and cover URLs for both server kinds", () => {
  expect(musicAlbumUrl(subsonic, "album 1")).toBe("https://music.example/app/#/album/album%201/show");
  expect(musicAlbumUrl({ ...subsonic, name: "Other" }, "album 1")).toBe("https://music.example");
  expect(musicAlbumUrl(subsonic, null)).toBe("https://music.example");
  expect(musicAlbumUrl(jellyfin, "album 1")).toBe("https://jelly.example/web/index.html#!/details?id=album%201");
  expect(musicAlbumUrl(jellyfin, null)).toBe("https://jelly.example/web/index.html");

  const cover = new URL(musicCoverUrl(subsonic, "cover 1"));
  expect(cover.pathname).toBe("/rest/getCoverArt.view");
  expect(cover.searchParams.get("id")).toBe("cover 1");
  expect(cover.searchParams.get("s")).toBe("salt");
  expect(musicCoverUrl(jellyfin, "cover/1")).toBe(
    "https://jelly.example/Items/cover%2F1/Images/Primary?api_key=tok%2Fen"
  );
});
