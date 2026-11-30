import { createHash } from "node:crypto";
import { beforeEach, expect, mock, test } from "bun:test";
import type { MusicMatch } from "../../shared/music-match";

class HttpError extends Error {
  constructor(
    public status: number,
    public key: string,
    public retryAfter = 0
  ) {
    super(`${status}:${key}`);
  }
}

class PinnedAddressError extends Error {
  constructor(public state: "private" | "unreachable") {
    super(state);
  }
}

const state = {
  responses: [] as (Response | Error)[],
  calls: [] as { url: string; init?: RequestInit }[],
  saved: [] as { userId: number; fields: Record<string, unknown> }[],
  removed: [] as number[],
  tokenAuth: [] as { userId: number; password: string; tokenAuth: boolean }[],
  matches: new Map<string, MusicMatch[]>(),
  remembered: [] as string[],
  forgotten: [] as string[],
  limits: [] as { key: string; max: number; seconds: number }[],
  limitError: null as Error | null,
};

mock.module("../http", () => ({
  HttpError,
  bad: (key: string) => {
    throw new HttpError(400, key);
  },
  fail: (status: number, key: string) => {
    throw new HttpError(status, key);
  },
  limit: async (key: string, max: number, seconds: number) => {
    state.limits.push({ key, max, seconds });
    if (state.limitError) throw state.limitError;
  },
}));
mock.module("../seal", () => ({
  seal: (value: string) => `sealed:${value}`,
  unseal: (value: string) => (value.startsWith("sealed:") ? value.slice(7) : null),
}));
mock.module("../music/pinned", () => ({
  PinnedAddressError,
  pinnedFetch: async (url: string, init?: RequestInit) => {
    state.calls.push({ url, init });
    const next = state.responses.shift();
    if (!next) throw new Error("no queued fetch response");
    if (next instanceof Error) throw next;
    return next;
  },
}));
mock.module("../music/matches", () => ({
  cachedMatches: (cache: string, userId: number, artist: string, track: string) =>
    state.matches.get(`${cache}:${userId}:${artist}:${track}`) ?? null,
  rememberMatches: (cache: string, userId: number, artist: string, track: string, matches: MusicMatch[]) => {
    state.remembered.push(`${cache}:${userId}:${artist}:${track}`);
    state.matches.set(`${cache}:${userId}:${artist}:${track}`, matches);
  },
  forgetMatches: (cache: string, userId: number) => {
    state.forgotten.push(`${cache}:${userId}`);
    for (const key of state.matches.keys()) if (key.startsWith(`${cache}:${userId}:`)) state.matches.delete(key);
  },
}));
mock.module("./repo", () => ({
  saveLink: async (userId: number, fields: Record<string, unknown>) => {
    state.saved.push({ userId, fields });
  },
  removeLink: async (userId: number) => {
    state.removed.push(userId);
  },
  setTokenAuth: async (link: { userId: number; password: string }, tokenAuth: boolean) => {
    state.tokenAuth.push({ userId: link.userId, password: link.password, tokenAuth });
  },
}));

const { auth, connect, disconnect, source, streamById, verify } = await import("./service");

const link = (fields: Record<string, unknown> = {}) => ({
  userId: 7,
  url: "https://music.test",
  username: "edi",
  password: "sealed:pw",
  name: "Navidrome",
  version: "0.54.2",
  openSubsonic: true,
  tokenAuth: true,
  createdAt: 1_700_000_000,
  ...fields,
});

const json = (body: unknown, status = 200) => Response.json(body, { status });
const subsonic = (body: Record<string, unknown>, status = 200) => json({ "subsonic-response": body }, status);
const queryOf = (url: string) => new URL(url).searchParams;
const md5 = (value: string) => createHash("md5").update(value).digest("hex");

beforeEach(() => {
  state.responses = [];
  state.calls = [];
  state.saved = [];
  state.removed = [];
  state.tokenAuth = [];
  state.matches = new Map();
  state.remembered = [];
  state.forgotten = [];
  state.limits = [];
  state.limitError = null;
});

test("connecting rejects an invalid URL before any request", async () => {
  await expect(connect(7, { url: "ftp://music.test", username: "edi", password: "pw" })).rejects.toMatchObject({
    status: 400,
    key: "invalidMusicServerUrl",
  });
  await expect(connect(7, { url: "not a url", username: "edi", password: "pw" })).rejects.toMatchObject({
    status: 400,
    key: "invalidMusicServerUrl",
  });
  expect(state.calls).toEqual([]);
});

test("connecting requires a cleaned username and a password", async () => {
  for (const input of [
    { url: "https://music.test", username: "  ", password: "pw" },
    { url: "https://music.test", username: "edi", password: "" },
  ]) {
    await expect(connect(7, input)).rejects.toMatchObject({
      status: 400,
      key: "musicServerCredentialsRequired",
    });
  }
  expect(state.calls).toEqual([]);
});

test("connecting verifies with token auth and stores the server details", async () => {
  state.responses = [subsonic({ status: "ok", type: "navidrome", serverVersion: "0.54.2", openSubsonic: true })];

  await connect(7, { url: "https://music.test/rest/", username: " edi ", password: "pw" });

  expect(state.calls).toHaveLength(1);
  const query = queryOf(state.calls[0]!.url);
  expect(state.calls[0]!.url.startsWith("https://music.test/rest/ping.view?")).toBe(true);
  expect(query.get("u")).toBe("edi");
  expect(query.get("v")).toBe("1.16.1");
  expect(query.get("c")).toBe("Sonosphere");
  expect(query.get("f")).toBe("json");
  expect(query.get("p")).toBeNull();
  const salt = query.get("s")!;
  expect(salt).toMatch(/^[0-9a-f]{12}$/);
  expect(query.get("t")).toBe(md5(`pw${salt}`));

  expect(state.saved).toEqual([
    {
      userId: 7,
      fields: {
        url: "https://music.test",
        username: "edi",
        password: "sealed:pw",
        name: "navidrome",
        version: "0.54.2",
        openSubsonic: true,
        tokenAuth: true,
        createdAt: expect.any(Number),
      },
    },
  ]);
  expect(state.forgotten).toEqual(["subsonic:7"]);
});

test("connecting falls back to password auth when the server rejects the token", async () => {
  state.responses = [
    subsonic({ status: "failed", error: { code: 40 } }),
    subsonic({ status: "ok", type: "gonic", version: "1.16.1" }),
  ];

  await connect(8, { url: "https://music.test", username: "edi", password: "pw" });

  expect(state.calls).toHaveLength(2);
  expect(queryOf(state.calls[0]!.url).get("t")).not.toBeNull();
  const second = queryOf(state.calls[1]!.url);
  expect(second.get("t")).toBeNull();
  expect(second.get("p")).toBe(`enc:${Buffer.from("pw", "utf8").toString("hex")}`);
  expect(state.saved[0]!.fields).toMatchObject({
    name: "gonic",
    version: "1.16.1",
    openSubsonic: false,
    tokenAuth: false,
  });
});

test("verify reports empty metadata when the server omits it", async () => {
  state.responses = [subsonic({ status: "ok" })];

  expect(await verify("https://music.test", "edi", "pw")).toEqual({
    name: "",
    version: "",
    openSubsonic: false,
    token: true,
  });
});

test("connecting reports auth, request and transport failures", async () => {
  state.responses = [
    subsonic({ status: "failed", error: { code: 40 } }),
    subsonic({ status: "failed", error: { code: 41 } }),
  ];
  await expect(connect(7, { url: "https://music.test", username: "edi", password: "pw" })).rejects.toMatchObject({
    status: 400,
    key: "musicServerAuthFailed",
  });

  state.responses = [subsonic({ status: "failed", error: { code: 50 } })];
  await expect(connect(7, { url: "https://music.test", username: "edi", password: "pw" })).rejects.toMatchObject({
    status: 502,
    key: "musicServerRequestFailed",
  });

  state.responses = [new Response("not json"), new Response("still not json")];
  await expect(connect(7, { url: "https://music.test", username: "edi", password: "pw" })).rejects.toMatchObject({
    status: 502,
    key: "musicServerRequestFailed",
  });

  state.responses = [new Error("offline")];
  await expect(connect(7, { url: "https://music.test", username: "edi", password: "pw" })).rejects.toMatchObject({
    status: 502,
    key: "musicServerUnreachable",
  });

  state.responses = [new PinnedAddressError("private")];
  await expect(connect(7, { url: "https://music.test", username: "edi", password: "pw" })).rejects.toMatchObject({
    status: 400,
    key: "musicServerPrivateAddress",
  });

  state.responses = [new PinnedAddressError("unreachable")];
  await expect(connect(7, { url: "https://music.test", username: "edi", password: "pw" })).rejects.toMatchObject({
    status: 502,
    key: "musicServerUnreachable",
  });

  expect(state.saved).toEqual([]);
});

test("a 401 without a Subsonic body retries the other auth mode", async () => {
  state.responses = [new Response(null, { status: 401 }), subsonic({ status: "ok", type: "navidrome" })];

  await connect(9, { url: "https://music.test", username: "edi", password: "pw" });

  expect(state.calls).toHaveLength(2);
  expect(state.saved[0]!.fields.tokenAuth).toBe(false);
});

test("auth exposes a fresh salt and token for direct clients", async () => {
  const result = await auth(link() as never);

  expect(result).toMatchObject({
    kind: "subsonic",
    base: "https://music.test",
    username: "edi",
    name: "Navidrome",
    direct: true,
  });
  expect(result.token).toMatch(/^[0-9a-f]{32}$/);
  expect(result.salt).toMatch(/^[0-9a-f]{12}$/);
  expect(result.token).toBe(md5(`pw${result.salt}`));
});

test("auth refuses a password that cannot be unsealed", async () => {
  await expect(auth(link({ password: "tampered" }) as never)).rejects.toMatchObject({
    status: 400,
    key: "musicServerAuthFailed",
  });
  expect(state.calls).toEqual([]);
});

test("disconnecting removes the link and cached matches", async () => {
  state.matches.set("subsonic:7:Artist:Song", []);

  await disconnect(7);

  expect(state.removed).toEqual([7]);
  expect(state.forgotten).toEqual(["subsonic:7"]);
  expect(state.matches.size).toBe(0);
});

test("a source search returns the proxy and the Navidrome album page", async () => {
  state.responses = [
    subsonic({
      status: "ok",
      searchResult3: {
        song: [
          { id: "song-1", albumId: "album-1", title: "Song", artist: "Artist", type: "music" },
          { id: "video-1", isVideo: true, title: "Song", artist: "Artist" },
        ],
      },
    }),
  ];

  expect(await source(link() as never, "Artist", "Song")).toEqual({
    proxy: "/api/music/stream?id=song-1",
    albumUrl: "https://music.test/app/#/album/album-1/show",
  });

  const query = queryOf(state.calls[0]!.url);
  expect(state.calls[0]!.url.startsWith("https://music.test/rest/search3.view?")).toBe(true);
  expect(query.get("query")).toBe("Artist Song");
  expect(query.get("songCount")).toBe("20");
  expect(query.get("artistCount")).toBe("0");
  expect(query.get("albumCount")).toBe("0");
  expect(state.limits).toEqual([{ key: "music-search:7", max: 240, seconds: 3600 }]);
  expect(state.remembered).toEqual(["subsonic:7:Artist:Song"]);
});

test("a cached search skips the request and the rate limit", async () => {
  state.matches.set("subsonic:7:Artist:Song", [{ id: "cached", albumId: null }]);

  expect(await source(link() as never, "Artist", "Song")).toEqual({
    proxy: "/api/music/stream?id=cached",
    albumUrl: "https://music.test",
  });
  expect(state.calls).toEqual([]);
  expect(state.limits).toEqual([]);
});

test("a search without a match is not found", async () => {
  state.responses = [subsonic({ status: "ok", searchResult3: { song: [] } })];

  await expect(source(link() as never, "Artist", "Song")).rejects.toMatchObject({
    status: 404,
    key: "musicServerNoMatch",
  });
  expect(state.remembered).toEqual(["subsonic:7:Artist:Song"]);
});

test("a search that changes auth mode records the working mode", async () => {
  state.responses = [
    subsonic({ status: "failed", error: { code: 42 } }),
    subsonic({
      status: "ok",
      searchResult3: { song: [{ id: "song-1", albumId: "album-1", title: "Song", artist: "Artist" }] },
    }),
  ];

  await expect(source(link() as never, "Artist", "Song")).resolves.toEqual({
    proxy: "/api/music/stream?id=song-1",
    albumUrl: "https://music.test/app/#/album/album-1/show",
  });

  expect(state.tokenAuth).toEqual([{ userId: 7, password: "sealed:pw", tokenAuth: false }]);
  expect(state.calls).toHaveLength(2);
});

test("a search that is rate limited does not reach the server", async () => {
  state.limitError = new HttpError(429, "goingABitFast");

  await expect(source(link() as never, "Artist", "Song")).rejects.toMatchObject({ status: 429 });
  expect(state.calls).toEqual([]);
});

test("a search that stays unauthorised fails", async () => {
  state.responses = [
    subsonic({ status: "failed", error: { code: 40 } }),
    subsonic({ status: "failed", error: { code: 40 } }),
  ];

  await expect(source(link() as never, "Artist", "Song")).rejects.toMatchObject({
    status: 400,
    key: "musicServerAuthFailed",
  });
});

test("streaming passes through partial audio and its metadata", async () => {
  state.responses = [
    new Response("audio", {
      status: 206,
      headers: {
        "Content-Type": "audio/flac",
        "Content-Length": "5",
        "Content-Range": "bytes 0-4/10",
        ETag: "abc",
        "Last-Modified": "today",
        "X-Other": "dropped",
      },
    }),
  ];

  const response = await streamById(link({ userId: 101 }) as never, "id with space", "bytes=0-4");

  expect(response.status).toBe(206);
  expect(response.headers.get("accept-ranges")).toBe("bytes");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("content-disposition")).toBe("inline");
  expect(response.headers.get("content-type")).toBe("audio/flac");
  expect(response.headers.get("content-range")).toBe("bytes 0-4/10");
  expect(response.headers.get("etag")).toBe("abc");
  expect(response.headers.get("last-modified")).toBe("today");
  expect(response.headers.get("x-other")).toBeNull();
  expect(await response.text()).toBe("audio");

  const call = state.calls[0]!;
  expect(call.url.startsWith("https://music.test/rest/stream.view?")).toBe(true);
  expect(queryOf(call.url).get("id")).toBe("id with space");
  expect(queryOf(call.url).get("t")).not.toBeNull();
  expect(new Headers(call.init?.headers).get("Range")).toBe("bytes=0-4");
});

test("streaming uses password auth when the link was verified that way", async () => {
  state.responses = [new Response("audio", { status: 200 })];

  const response = await streamById(link({ userId: 102, tokenAuth: false }) as never, "song", null);

  expect(await response.text()).toBe("audio");
  expect(queryOf(state.calls[0]!.url).get("p")).toBe(`enc:${Buffer.from("pw", "utf8").toString("hex")}`);
  expect(new Headers(state.calls[0]!.init?.headers).get("Range")).toBeNull();
});

test("an expired stream token is retried once and the working mode remembered", async () => {
  state.responses = [new Response(null, { status: 401 }), new Response("audio", { status: 200 })];

  expect(await (await streamById(link({ userId: 103 }) as never, "song", null)).text()).toBe("audio");
  expect(state.calls).toHaveLength(2);
  expect(queryOf(state.calls[0]!.url).get("t")).not.toBeNull();
  expect(queryOf(state.calls[1]!.url).get("p")).not.toBeNull();
  await Promise.resolve();
  expect(state.tokenAuth).toEqual([{ userId: 103, password: "sealed:pw", tokenAuth: false }]);

  state.responses = [new Response("again", { status: 200 })];
  expect(await (await streamById(link({ userId: 103 }) as never, "song-2", null)).text()).toBe("again");
  expect(state.calls).toHaveLength(3);
  expect(queryOf(state.calls[2]!.url).get("p")).not.toBeNull();
});

test("streaming maps auth, missing and server failures", async () => {
  state.responses = [new Response(null, { status: 401 }), new Response(null, { status: 401 })];
  await expect(streamById(link({ userId: 104 }) as never, "song", null)).rejects.toMatchObject({
    status: 400,
    key: "musicServerAuthFailed",
  });

  state.responses = [new Response(null, { status: 404 })];
  await expect(streamById(link({ userId: 104 }) as never, "song", null)).rejects.toMatchObject({
    status: 404,
    key: "musicServerNoMatch",
  });

  state.responses = [new Response(null, { status: 500 })];
  await expect(streamById(link({ userId: 104 }) as never, "song", null)).rejects.toMatchObject({
    status: 502,
    key: "musicServerRequestFailed",
  });

  state.responses = [new Error("offline")];
  await expect(streamById(link({ userId: 104 }) as never, "song", null)).rejects.toMatchObject({
    status: 502,
    key: "musicServerRequestFailed",
  });

  state.responses = [new PinnedAddressError("private")];
  await expect(streamById(link({ userId: 104 }) as never, "song", null)).rejects.toMatchObject({
    status: 400,
    key: "musicServerPrivateAddress",
  });
});

test("streaming reads auth and missing errors from a JSON reply", async () => {
  state.responses = [
    json({ "subsonic-response": { status: "failed", error: { code: 40 } } }),
    new Response("audio", { status: 200 }),
  ];
  expect(await (await streamById(link({ userId: 105 }) as never, "song", null)).text()).toBe("audio");

  state.responses = [json({ "subsonic-response": { status: "failed", error: { code: 70 } } })];
  await expect(streamById(link({ userId: 105 }) as never, "song", null)).rejects.toMatchObject({
    status: 404,
    key: "musicServerNoMatch",
  });
});

test("streaming reads missing errors from an XML reply and passes 416 through", async () => {
  state.responses = [
    new Response('<subsonic-response><error code="70"/></subsonic-response>', {
      headers: { "Content-Type": "text/xml" },
    }),
  ];
  await expect(streamById(link({ userId: 106 }) as never, "song", null)).rejects.toMatchObject({
    status: 404,
    key: "musicServerNoMatch",
  });

  state.responses = [new Response(null, { status: 416, headers: { "Content-Range": "bytes */10" } })];
  const response = await streamById(link({ userId: 106 }) as never, "song", "bytes=20-");
  expect(response.status).toBe(416);
  expect(response.headers.get("content-range")).toBe("bytes */10");
});

test("streaming refuses an unreadable stored password", async () => {
  await expect(streamById(link({ userId: 107, password: "tampered" }) as never, "song", null)).rejects.toMatchObject({
    status: 400,
    key: "musicServerAuthFailed",
  });
  expect(state.calls).toEqual([]);
});

test("streaming does not update the stored mode when the token did not change", async () => {
  state.responses = [new Response("audio", { status: 200 })];

  await streamById(link({ userId: 108 }) as never, "song", null);

  expect(state.tokenAuth).toEqual([]);
});

test("streaming returns the URL-provided album link for other servers", async () => {
  state.responses = [
    subsonic({
      status: "ok",
      searchResult3: { song: [{ id: "song-1", albumId: "album-1", title: "Song", artist: "Artist" }] },
    }),
  ];

  expect(await source(link({ name: "Gonic" }) as never, "Artist", "Song")).toEqual({
    proxy: "/api/music/stream?id=song-1",
    albumUrl: "https://music.test",
  });
});
