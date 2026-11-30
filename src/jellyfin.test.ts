import { afterEach, expect, spyOn, test } from "bun:test";
import type { JellyfinAuth } from "../shared/jellyfin";
import { directMatches, directStreamUrl } from "./jellyfin";

const auth: JellyfinAuth = {
  kind: "jellyfin",
  base: "https://jelly.example/base",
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

test("searches Jellyfin and keeps only matching audio items", async () => {
  fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({
      Items: [
        { Id: "one", Name: "Track", Artists: ["Artist"], AlbumId: "album" },
        { Id: "two", Name: "Track", Artists: ["Someone Else"] },
        { Id: "three", Type: "Video", Name: "Track", Artists: ["Artist"] },
      ],
    })
  );
  expect(await directMatches(auth, "Artist", "Track")).toEqual([{ id: "one", albumId: "album" }]);

  const [input, init] = fetchMock.mock.calls[0]!;
  const url = new URL(String(input));
  expect(url.origin + url.pathname).toBe("https://jelly.example/base/Items");
  expect(url.searchParams.get("userId")).toBe("user id");
  expect(url.searchParams.get("searchTerm")).toBe("Artist Track");
  expect(url.searchParams.get("includeItemTypes")).toBe("Audio");
  expect(url.searchParams.get("recursive")).toBe("true");
  expect(url.searchParams.get("limit")).toBe("20");
  expect(url.searchParams.get("fields")).toBe("AlbumId,Artists,RunTimeTicks");
  expect(url.searchParams.get("api_key")).toBe("tok/en");
  expect(init?.credentials).toBe("omit");
  expect(init?.mode).toBe("cors");
});

test("truncates a long search term before sending it", async () => {
  fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ Items: [] }));
  await directMatches(auth, "a".repeat(400), "b".repeat(400));
  const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
  expect(url.searchParams.get("searchTerm")).toHaveLength(500);
});

test("returns null for a failed or malformed Jellyfin reply", async () => {
  fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(new Response("no", { status: 500 }));
  expect(await directMatches(auth, "Artist", "Track")).toBeNull();

  fetchMock.mockRestore();
  fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(new Response("<html>"));
  expect(await directMatches(auth, "Artist", "Track")).toEqual([]);

  fetchMock.mockRestore();
  fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(Response.json(null));
  expect(await directMatches(auth, "Artist", "Track")).toEqual([]);
});

test("builds an encoded direct stream URL", () => {
  const url = new URL(directStreamUrl(auth, "id/with space"));
  expect(url.origin + url.pathname).toBe("https://jelly.example/base/Audio/id%2Fwith%20space/stream");
  expect(url.searchParams.get("static")).toBe("true");
  expect(url.searchParams.get("api_key")).toBe("tok/en");
});
