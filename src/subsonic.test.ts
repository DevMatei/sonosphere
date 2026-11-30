import { afterEach, expect, spyOn, test } from "bun:test";
import type { SubsonicAuth } from "../shared/subsonic";
import { directMatches, directStreamUrl } from "./subsonic";

const auth: SubsonicAuth = {
  kind: "subsonic",
  base: "https://music.example/base",
  username: "listener",
  name: "Navidrome",
  token: "token",
  salt: "salt",
  direct: true,
};

let fetchMock: ReturnType<typeof spyOn> | undefined;
afterEach(() => {
  fetchMock?.mockRestore();
  fetchMock = undefined;
});

test("searches Subsonic and keeps matching songs", async () => {
  fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({
      "subsonic-response": {
        status: "ok",
        searchResult3: {
          song: [
            { id: "one", title: "Track", artist: "Artist", albumId: "album" },
            { id: 2, title: "Track", artist: "Artist" },
            { id: "three", title: "Track", artist: "Other" },
            { id: "four", title: "Track", artist: "Artist", isVideo: true },
          ],
        },
      },
    })
  );
  expect(await directMatches(auth, "Artist", "Track")).toEqual([
    { id: "one", albumId: "album" },
    { id: "2", albumId: null },
  ]);

  const [input, init] = fetchMock.mock.calls[0]!;
  const url = new URL(String(input));
  expect(url.origin + url.pathname).toBe("https://music.example/base/rest/search3.view");
  expect(url.searchParams.get("u")).toBe("listener");
  expect(url.searchParams.get("t")).toBe("token");
  expect(url.searchParams.get("s")).toBe("salt");
  expect(url.searchParams.get("query")).toBe("Artist Track");
  expect(url.searchParams.get("songCount")).toBe("20");
  expect(init?.credentials).toBe("omit");
  expect(init?.mode).toBe("cors");
});

test("returns null for HTTP failures, failed statuses and malformed replies", async () => {
  fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(new Response("no", { status: 503 }));
  expect(await directMatches(auth, "Artist", "Track")).toBeNull();

  fetchMock.mockRestore();
  fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({ "subsonic-response": { status: "failed" } })
  );
  expect(await directMatches(auth, "Artist", "Track")).toBeNull();

  fetchMock.mockRestore();
  fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(new Response("<html>"));
  expect(await directMatches(auth, "Artist", "Track")).toBeNull();

  fetchMock.mockRestore();
  fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ "subsonic-response": { status: "ok" } }));
  expect(await directMatches(auth, "Artist", "Track")).toEqual([]);
});

test("builds an encoded direct stream URL with all credentials", () => {
  const url = new URL(directStreamUrl(auth, "song/1"));
  expect(url.origin + url.pathname).toBe("https://music.example/base/rest/stream.view");
  expect(url.searchParams.get("u")).toBe("listener");
  expect(url.searchParams.get("v")).toBe("1.16.1");
  expect(url.searchParams.get("c")).toBe("Sonosphere");
  expect(url.searchParams.get("f")).toBe("json");
  expect(url.searchParams.get("t")).toBe("token");
  expect(url.searchParams.get("s")).toBe("salt");
  expect(url.searchParams.get("id")).toBe("song/1");
});
