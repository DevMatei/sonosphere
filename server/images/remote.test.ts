import { afterAll, beforeEach, expect, mock, test } from "bun:test";

mock.module("../db/client", () => ({
  db: {},
  transact: async () => {
    throw new Error("not used");
  },
  retrySql: async (fn: () => Promise<unknown>) => fn(),
}));

const state = {
  userAgent: "Sonosphere test agent",
  calls: [] as { url: string; init?: RequestInit }[],
  response: null as Response | Error | null,
};

mock.module("../metadata/sources", () => ({
  agent: () => state.userAgent,
}));

const { fetchRemote, readCapped, sized } = await import("./remote");

const originalFetch = globalThis.fetch;

beforeEach(() => {
  state.calls = [];
  state.response = null;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    state.calls.push({ url: String(input), init });
    if (state.response instanceof Error) throw state.response;
    return state.response ?? new Response(null, { status: 500 });
  }) as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4, 5]);

test("rewrites Spotify artwork to the requested size", () => {
  const album = "https://i.scdn.co/image/ab67616d0000b2730123456789abcdef01234567";
  expect(sized(album, false)).toBe("https://i.scdn.co/image/ab67616d000082c10123456789abcdef01234567");
  expect(sized(album, true)).toBe("https://i.scdn.co/image/ab67616d00001e020123456789abcdef01234567");

  const artist = "https://i.scdn.co/image/ab6761610000e5eb0123456789abcdef01234567";
  expect(sized(artist, false)).toBe(artist);
  expect(sized(artist, true)).toBe("https://i.scdn.co/image/ab676161000051740123456789abcdef01234567");
});

test("rewrites Last.fm and Wikimedia artwork to the requested size", () => {
  const lastfm = "https://lastfm.freetls.fastly.net/i/u/64s/0123456789abcdef0123456789abcdef.jpg";
  expect(sized(lastfm, true)).toBe(
    "https://lastfm.freetls.fastly.net/i/u/300x300/0123456789abcdef0123456789abcdef.webp"
  );
  expect(sized(lastfm, false)).toBe("https://lastfm.freetls.fastly.net/i/u/_/0123456789abcdef0123456789abcdef.webp");

  const wikimedia = "https://commons.wikimedia.org/wiki/Special:FilePath/Example.jpg?width=640";
  expect(sized(wikimedia, true)).toBe("https://commons.wikimedia.org/wiki/Special:FilePath/Example.jpg?width=300");
  expect(sized(wikimedia, false)).toBe("https://commons.wikimedia.org/wiki/Special:FilePath/Example.jpg?width=1200");
});

test("leaves unknown artwork addresses alone", () => {
  for (const url of [
    "https://i.scdn.co/image/unknown",
    "https://example.com/picture.jpg",
    "https://lastfm.freetls.fastly.net/i/u/64s/not-a-hash.jpg",
  ])
    expect(sized(url, true)).toBe(url);
});

test("reads a body under the byte cap", async () => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2]));
      controller.enqueue(new Uint8Array([3]));
      controller.close();
    },
  });
  expect([...(await readCapped(body))!]).toEqual([1, 2, 3]);
});

test("stops reading once the body passes the byte cap", async () => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(5_000_000));
      controller.enqueue(new Uint8Array(2));
      controller.close();
    },
  });
  expect(await readCapped(body)).toBeNull();
});

test("fetches an allowed picture and identifies its format", async () => {
  state.response = new Response(png, { headers: { "Content-Type": "image/png" } });

  const picture = await fetchRemote("https://i.scdn.co/image/abcdef");

  expect(picture?.mime).toBe("image/png");
  expect([...picture!.data]).toEqual([...png]);
  expect(state.calls).toHaveLength(1);
  expect(state.calls[0]!.url).toBe("https://i.scdn.co/image/abcdef");
  expect(new Headers(state.calls[0]!.init?.headers).get("User-Agent")).toBe(state.userAgent);
  expect(state.calls[0]!.init?.redirect).toBe("manual");
});

test("follows redirects only to allowed hosts", async () => {
  state.response = new Response(png, { status: 200 });
  const responses = [
    new Response(null, { status: 302, headers: { Location: "https://upload.wikimedia.org/a.jpg" } }),
    state.response,
  ];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    state.calls.push({ url: String(input), init });
    return responses.shift()!;
  }) as typeof fetch;

  const picture = await fetchRemote("https://commons.wikimedia.org/wiki/Special:FilePath/a.jpg");
  expect(picture?.mime).toBe("image/png");
  expect(state.calls.map(({ url }) => url)).toEqual([
    "https://commons.wikimedia.org/wiki/Special:FilePath/a.jpg",
    "https://upload.wikimedia.org/a.jpg",
  ]);
  expect(state.calls[0]!.init?.signal).toBeInstanceOf(AbortSignal);
  expect(state.calls[1]!.init?.signal).toBe(state.calls[0]!.init?.signal);
});

test("refuses a redirect that leaves the allowed hosts", async () => {
  state.response = new Response(null, { status: 302, headers: { Location: "https://127.0.0.1/private" } });

  expect(await fetchRemote("https://i.scdn.co/image/abcdef")).toBeNull();
  expect(state.calls).toHaveLength(1);
});

test("refuses disallowed schemes, hosts, ports and too many redirects", async () => {
  for (const url of [
    "http://i.scdn.co/image/abcdef",
    "https://example.com/picture.jpg",
    "https://i.scdn.co:8443/image/abcdef",
  ]) {
    expect(await fetchRemote(url)).toBeNull();
  }
  expect(state.calls).toHaveLength(0);
  await expect(fetchRemote("not a url")).rejects.toThrow();

  state.response = new Response(null, { status: 302, headers: { Location: "https://i.scdn.co/image/again" } });
  expect(await fetchRemote("https://i.scdn.co/image/abcdef")).toBeNull();
  expect(state.calls).toHaveLength(4);
});

test("returns null for failed responses, missing bodies, oversized and unrecognised data", async () => {
  state.response = new Response("nope", { status: 404 });
  expect(await fetchRemote("https://i.scdn.co/image/abcdef")).toBeNull();

  state.response = new Response(null, { status: 204 });
  expect(await fetchRemote("https://i.scdn.co/image/abcdef")).toBeNull();

  state.response = new Response(new Uint8Array(5_000_001));
  expect(await fetchRemote("https://i.scdn.co/image/abcdef")).toBeNull();

  state.response = new Response(new Uint8Array([1, 2, 3]));
  expect(await fetchRemote("https://i.scdn.co/image/abcdef")).toBeNull();
});

test("surfaces a network failure to the caller", async () => {
  state.response = new Error("offline");
  await expect(fetchRemote("https://i.scdn.co/image/abcdef")).rejects.toThrow("offline");
});
