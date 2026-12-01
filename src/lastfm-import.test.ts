import { afterEach, expect, spyOn, test } from "bun:test";
import { IMPORT_CHUNK } from "../shared/imports";
import { t } from "./i18n";
import { importLastfm } from "./lastfm-import";

const signal = () => new AbortController().signal;
const ignoreProgress = () => {};

function fixture(responses: Response[]) {
  const respond = async () => {
    const response = responses.shift();
    if (!response) throw new Error("Unexpected fixture request");
    return response;
  };
  return spyOn(globalThis, "fetch").mockImplementation(Object.assign(respond, { preconnect: fetch.preconnect }));
}

let fetchMock: ReturnType<typeof fixture> | undefined;
afterEach(() => fetchMock?.mockRestore());

test("Last.fm retries a rejected page size and uploads normalized recent tracks", async () => {
  const valid = {
    artist: { "#text": " Band " },
    name: " Song ",
    album: { name: " Album " },
    date: { uts: "1700000000" },
  };
  const job = { id: 7 };
  fetchMock = fixture([
    Response.json({ error: 6, message: "Invalid limit" }, { status: 400 }),
    Response.json({
      recenttracks: {
        "@attr": { page: "1", total: "2", totalPages: "1", perPage: "200" },
        track: [valid, { name: "Bad row" }, { ...valid, "@attr": { nowplaying: "true" } }],
      },
    }),
    Response.json({ job }),
    Response.json({}),
    Response.json({ job: { ...job, status: "queued" } }),
  ]);
  const progress: number[][] = [];
  const result = await importLastfm("fixture user", "both", signal(), (done, total) => progress.push([done, total]));
  const calls = fetchMock.mock.calls;
  expect(calls).toHaveLength(5);
  const first = new URL(String(calls[0]?.[0]));
  const retry = new URL(String(calls[1]?.[0]));
  expect(first.searchParams.get("limit")).toBe("1000");
  expect(retry.searchParams.get("limit")).toBe("200");
  expect(retry.searchParams.get("to")).toBe(first.searchParams.get("to"));
  expect(retry.searchParams.get("method")).toBe("user.getrecenttracks");
  expect(retry.searchParams.get("user")).toBe("fixture user");
  expect(calls.slice(2).map(([path]) => path)).toEqual(["/api/import", "/api/import/7/chunk", "/api/import/7/start"]);
  expect(JSON.parse(String(calls[2]?.[1]?.body))).toEqual({
    kind: "scrobbles",
    total: 2,
    lastfmUser: "fixture user",
    thenLoved: true,
  });
  expect(JSON.parse(String(calls[3]?.[1]?.body))).toEqual({
    n: 0,
    rows: [
      { artist: "Band", track: "Song", album: "Album", timestamp: 1700000000 },
      { artist: "", track: "", album: "" },
    ],
  });
  expect(progress).toEqual([[2, 2]]);
  expect(result.job?.status).toBe("queued");
});

test.each([
  ["rate limiting", () => Response.json({ error: 29 }, { status: 429 }), "player.lastfmRateLimited"],
  ["malformed JSON", () => new Response("<html>"), "player.lastfmFailed"],
  [
    "a wrong page",
    () => Response.json({ lovedtracks: { "@attr": { page: "2", total: "1" } } }),
    "player.lastfmUnexpected",
  ],
] as const)("Last.fm stops on %s without retrying or starting an import", async (_name, reply, message) => {
  fetchMock = fixture([reply()]);
  await expect(importLastfm("listener", "loved", signal(), ignoreProgress)).rejects.toThrow(t(message));
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("Last.fm rotates an invalid credential once and reads the single-object loved-track shape", async () => {
  fetchMock = fixture([
    Response.json({ error: 10, message: "Invalid API key" }),
    Response.json({
      lovedtracks: {
        "@attr": { page: "1", total: "1", totalPages: "1" },
        track: { artist: { name: "Band" }, name: "Song", date: { uts: "1700000000" } },
      },
    }),
    Response.json({ job: { id: 8 } }),
    Response.json({}),
    Response.json({ job: { id: 8, status: "queued" } }),
  ]);
  await importLastfm("listener", "loved", signal(), ignoreProgress);

  const calls = fetchMock.mock.calls;
  expect(calls).toHaveLength(5);
  const first = new URL(String(calls[0]?.[0]));
  const retry = new URL(String(calls[1]?.[0]));
  expect(first.searchParams.has("api_key")).toBe(true);
  expect(retry.searchParams.has("api_key")).toBe(true);
  expect(first.searchParams.get("api_key") !== retry.searchParams.get("api_key")).toBe(true);
  expect(retry.searchParams.get("method")).toBe("user.getlovedtracks");
  expect(retry.searchParams.has("to")).toBe(false);
  expect(JSON.parse(String(calls[3]?.[1]?.body))).toEqual({
    n: 0,
    rows: [{ artist: "Band", track: "Song", album: "", timestamp: 1700000000 }],
  });
});

test("downloads ahead of a slow upload with one waiting chunk and starts only after ordered uploads", async () => {
  const firstUpload = Promise.withResolvers<void>();
  const secondPage = Promise.withResolvers<void>();
  const pages: number[] = [];
  const chunks: number[] = [];
  let started = false;
  const respond = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "https://sonosphere.test");
    if (url.hostname === "ws.audioscrobbler.com") {
      const page = Number(url.searchParams.get("page"));
      pages.push(page);
      return Response.json({
        recenttracks: {
          "@attr": { page: String(page), total: String(IMPORT_CHUNK * 3), totalPages: "3", perPage: "1000" },
          track: Array.from({ length: IMPORT_CHUNK }, () => ({
            artist: "Fixture",
            name: `Page ${page}`,
            date: { uts: "1700000000" },
          })),
        },
      });
    }
    if (url.pathname.endsWith("/chunk")) {
      const { n } = JSON.parse(String(init?.body));
      chunks.push(n);
      if (n === 0) await firstUpload.promise;
    }
    if (url.pathname.endsWith("/start")) started = true;
    return Response.json({ job: { id: 9 } });
  };
  fetchMock = spyOn(globalThis, "fetch").mockImplementation(Object.assign(respond, { preconnect: fetch.preconnect }));
  const imported = importLastfm("fixture", "scrobbles", signal(), (done) => {
    if (done === IMPORT_CHUNK * 2) secondPage.resolve();
  });
  try {
    await secondPage.promise;
    expect(pages).toEqual([1, 2]);
    expect(chunks).toEqual([0]);
    expect(started).toBe(false);
  } finally {
    firstUpload.resolve();
  }
  await imported;
  expect(pages).toEqual([1, 2, 3]);
  expect(chunks).toEqual([0, 1, 2]);
  expect(started).toBe(true);
});

test("preserves the staged upload if Last.fm import finalization fails", async () => {
  fetchMock = fixture([
    Response.json({
      lovedtracks: {
        "@attr": { page: "1", total: "1", totalPages: "1" },
        track: { artist: "Band", name: "Song", date: { uts: "1700000000" } },
      },
    }),
    Response.json({ job: { id: 9 } }),
    Response.json({}),
    new Response(null, { status: 503 }),
  ]);
  await expect(importLastfm("listener", "loved", signal(), ignoreProgress)).rejects.toThrow();
  expect(fetchMock.mock.calls.slice(1).map(([path]) => path)).toEqual([
    "/api/import",
    "/api/import/9/chunk",
    "/api/import/9/start",
  ]);
});
