import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Raw } from "./store";

const dir = mkdtempSync(join(tmpdir(), "sonosphere-corrections-"));
process.env.DATA_DIR = dir;

const EXPECTED_SOURCES: ("artist" | "albumTrack" | "combined" | "redirects" | "mbArtists" | "mbAlbums")[] = [
  "artist",
  "albumTrack",
  "combined",
  "redirects",
  "mbArtists",
  "mbAlbums",
];

const store = await import("./store");
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function raw(at: number): Raw {
  return {
    artist: { version: "a" },
    albumTrack: { version: "b" },
    combined: { version: "c" },
    redirects: { version: "d" },
    mbArtists: { version: "e" },
    mbAlbums: { version: "f" },
    at,
  };
}

function fetcher(handler: (url: string, index: number) => Response | Promise<Response>) {
  const calls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    return handler(url, calls.length - 1);
  }) as typeof fetch;
  return calls;
}

test("readSaved returns null before anything is saved", async () => {
  expect(await store.readSaved()).toBeNull();
});

test("save and readSaved round-trip every source and timestamp", async () => {
  const saved = raw(123);
  store.save(saved);

  expect(await store.readSaved()).toEqual(saved);
  expect(JSON.parse(readFileSync(join(dir, "corrections.json"), "utf8"))).toEqual(saved);
});

test("source list matches the six upstream files", () => {
  expect(EXPECTED_SOURCES).toEqual(["artist", "albumTrack", "combined", "redirects", "mbArtists", "mbAlbums"]);
  expect(store.SOURCES).toEqual(EXPECTED_SOURCES);
});

test("download fetches every source and stamps the refresh time", async () => {
  const calls = fetcher((url) => new Response(JSON.stringify({ source: url })));

  const result = await store.download(null, () => {
    throw new Error("should not report an error");
  });

  expect(calls).toHaveLength(6);
  expect(calls[0]).toContain("/lotus/main/artist.json");
  expect(calls[1]).toContain("/lotus/main/album_track.json");
  expect(calls[2]).toContain("/lotus/main/combined_artists.json");
  expect(calls[3]).toContain("/lotus/main/redirects.json");
  expect(calls[4]).toContain("/oracle/main/artists.json");
  expect(calls[5]).toContain("/oracle/main/albums.json");
  expect(result.artist).toEqual({ source: calls[0] });
  expect(result.mbAlbums).toEqual({ source: calls[5] });
  expect(typeof result.at).toBe("number");
});

test("download keeps previous data for a source that failed", async () => {
  const previous = raw(100);
  const errors: { source: string; error: unknown }[] = [];
  fetcher((url) => {
    if (url.includes("artist.json")) return new Response("nope", { status: 503 });
    return new Response(JSON.stringify({ fresh: url }));
  });

  const result = await store.download(previous, (source, error) => errors.push({ source, error }));

  expect(result.artist).toEqual({ version: "a" });
  expect(result.albumTrack).toEqual({ fresh: expect.stringContaining("album_track.json") });
  expect(result.at).toBe(100);
  expect(errors.map((e) => e.source)).toEqual(["artist"]);
  expect(String(errors[0]!.error)).toContain("HTTP 503");
});

test("download rejects a source that is not a JSON object", async () => {
  const previous = raw(100);
  const errors: string[] = [];
  fetcher((url) => (url.includes("artist.json") ? new Response("[1,2]") : new Response(JSON.stringify({ ok: url }))));

  const result = await store.download(previous, (source) => errors.push(source));

  expect(result.artist).toEqual({ version: "a" });
  expect(errors).toEqual(["artist"]);
});

test("download rejects an unexpectedly large source without parsing it", async () => {
  const previous = raw(100);
  const errors: string[] = [];
  fetcher((url) =>
    url.includes("artist.json")
      ? new Response("x".repeat(5_000_001), { headers: { "Content-Type": "application/json" } })
      : new Response(JSON.stringify({ ok: url }))
  );

  const result = await store.download(previous, (source) => errors.push(source));

  expect(result.artist).toEqual({ version: "a" });
  expect(errors).toEqual(["artist"]);
});

test("download reports every failed source and keeps the previous copy", async () => {
  const previous = raw(100);
  const errors: string[] = [];
  fetcher(() => new Response("down", { status: 500 }));

  expect(await store.download(previous, (source) => errors.push(source))).toBe(previous);
  expect(errors).toEqual([...EXPECTED_SOURCES]);
});

test("download throws when nothing is available and there is no previous copy", async () => {
  const errors: string[] = [];
  fetcher(() => new Response("down", { status: 500 }));

  await expect(store.download(null, (source) => errors.push(source))).rejects.toThrow(
    "No correction sources available"
  );
  expect(errors).toEqual([...EXPECTED_SOURCES]);
});

test("readSaved reuses the parsed copy until the file changes", async () => {
  store.save(raw(1));
  const first = await store.readSaved();

  expect(await store.readSaved()).toBe(first);

  store.save(raw(2));
  expect((await store.readSaved())?.at).toBe(2);
});
