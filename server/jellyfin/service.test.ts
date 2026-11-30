import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";

const state = {
  fetch: [] as (Response | Error)[],
  fetchCalls: [] as { url: string; init?: RequestInit & { resolved?: unknown } }[],
  reach: [] as string[],
  reachError: null as Error | null,
  saved: [] as { userId: number; fields: Record<string, unknown> }[],
  savedError: null as Error | null,
  removed: [] as number[],
  removedError: null as Error | null,
  stream: [] as (Response | Error)[],
  streamCalls: [] as { url: string; range: string | null; resolved?: unknown }[],
  attempt: true,
  matches: new Map<string, unknown[]>(),
  forgotten: [] as string[],
};

mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: null as Viewer | null, actor: null as Viewer | null }),
  impersonating: () => false,
  tokenOf: () => "",
}));
mock.module("../site/roles", () => ({
  isStaff: () => false,
  isAdmin: () => false,
  configAdminClaims: async () => new Map(),
  configAdminIds: async () => [],
  configAdmins: async () => [],
  syncAdmins: async () => {},
}));
mock.module("../site/audit", () => ({ audit: async () => {}, auditTx: async () => {} }));
mock.module("../kv", () => ({
  attempt: async () => state.attempt,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
mock.module("../seal", () => ({
  seal: (value: string) => `sealed:${value}`,
  unseal: (value: string) => (value.startsWith("sealed:") ? value.slice(7) : null),
}));
const reached = { state: "ok" as const, addresses: [{ address: "203.0.113.4", family: 4 as const }] };

mock.module("../music/reach", () => ({
  requireReachable: async (url: string) => {
    state.reach.push(url);
    if (state.reachError) throw state.reachError;
    return reached;
  },
}));
mock.module("../music/pinned", () => ({
  pinnedFetch: async (url: string, init?: RequestInit) => {
    state.fetchCalls.push({ url, init });
    const next = state.fetch.shift();
    if (!next) throw new Error("no queued fetch response");
    if (next instanceof Error) throw next;
    return next;
  },
}));
mock.module("../music/matches", () => ({
  cachedMatches: (cache: string, userId: number, artist: string, track: string) =>
    state.matches.get(`${cache}:${userId}:${artist}:${track}`) ?? null,
  rememberMatches: (cache: string, userId: number, artist: string, track: string, matches: unknown[]) => {
    state.matches.set(`${cache}:${userId}:${artist}:${track}`, matches);
  },
  forgetMatches: (cache: string, userId: number) => {
    state.forgotten.push(`${cache}:${userId}`);
    for (const key of state.matches.keys()) if (key.startsWith(`${cache}:${userId}:`)) state.matches.delete(key);
  },
}));
mock.module("./repo", () => ({
  saveLink: async (userId: number, fields: Record<string, unknown>) => {
    if (state.savedError) throw state.savedError;
    state.saved.push({ userId, fields });
  },
  removeLink: async (userId: number) => {
    if (state.removedError) throw state.removedError;
    state.removed.push(userId);
  },
}));
mock.module("./stream", () => ({
  fetchStream: async (url: string, range: string | null, _send?: unknown, resolved?: unknown) => {
    state.streamCalls.push({ url, range, resolved });
    const next = state.stream.shift();
    if (!next) throw new Error("no queued stream response");
    if (next instanceof Error) throw next;
    return next;
  },
}));

const { connect, disconnect, auth, source, streamById } = await import("./service");
const { HttpError } = await import("../http");

const link = (userId: number, fields: Record<string, unknown> = {}) => ({
  userId,
  url: "https://jellyfin.test",
  username: "edi",
  password: "sealed:pw",
  jellyfinUserId: "jellyfin-user",
  deviceId: "device-id",
  name: "Jellyfin",
  version: "10.9.0",
  createdAt: 1_700_000_000,
  ...fields,
});

const json = (body: unknown, status = 200) => Response.json(body, { status });

beforeEach(() => {
  state.fetch = [];
  state.fetchCalls = [];
  state.reach = [];
  state.reachError = null;
  state.saved = [];
  state.savedError = null;
  state.removed = [];
  state.removedError = null;
  state.stream = [];
  state.streamCalls = [];
  state.attempt = true;
  state.matches = new Map();
  state.forgotten = [];
});

test("connecting rejects an invalid server URL before any network check", async () => {
  await expect(connect(1, { url: "ftp://jellyfin.test", username: "edi", password: "pw" })).rejects.toMatchObject({
    status: 400,
    key: "invalidMusicServerUrl",
  });
  expect(state.reach).toEqual([]);
});

test("connecting requires both a username and a password", async () => {
  for (const input of [
    { url: "https://jellyfin.test", username: "  ", password: "pw" },
    { url: "https://jellyfin.test", username: "edi", password: "" },
  ]) {
    await expect(connect(1, input)).rejects.toMatchObject({
      status: 400,
      key: "musicServerCredentialsRequired",
    });
  }
  expect(state.reach).toEqual([]);
});

test("an unreachable server, rejected credentials and server errors are reported", async () => {
  state.fetch = [new Error("offline")];
  await expect(connect(1, { url: "https://jellyfin.test", username: "edi", password: "pw" })).rejects.toMatchObject({
    status: 502,
    key: "musicServerUnreachable",
  });

  state.fetch = [json({}, 401)];
  await expect(connect(1, { url: "https://jellyfin.test", username: "edi", password: "pw" })).rejects.toMatchObject({
    status: 400,
    key: "musicServerAuthFailed",
  });

  state.fetch = [json({}, 500)];
  await expect(connect(1, { url: "https://jellyfin.test", username: "edi", password: "pw" })).rejects.toMatchObject({
    status: 502,
    key: "musicServerRequestFailed",
  });
});

test("malformed login responses are refused", async () => {
  for (const body of [{ AccessToken: "token" }, { User: { Id: "user" } }, { AccessToken: "token", User: { Id: 5 } }]) {
    state.fetch = [json(body)];
    await expect(connect(1, { url: "https://jellyfin.test", username: "edi", password: "pw" })).rejects.toMatchObject({
      status: 502,
      key: "musicServerRequestFailed",
    });
  }
});

test("a successful connection seals the password, records the server and caches the token", async () => {
  state.fetch = [
    json({ AccessToken: "access-token", User: { Id: "jellyfin-user" } }),
    json({ ServerName: "Home Jellyfin", Version: "10.9.0" }),
  ];

  await connect(101, { url: "https://jellyfin.test/rest/", username: " edi ", password: "secret" });

  expect(state.reach).toEqual(["https://jellyfin.test"]);
  expect(state.fetchCalls.map(({ url }) => url)).toEqual([
    "https://jellyfin.test/Users/AuthenticateByName",
    "https://jellyfin.test/System/Info/Public",
  ]);
  expect(new Headers(state.fetchCalls[0]!.init?.headers).get("Authorization")).toContain("DeviceId=");
  expect(JSON.parse(String(state.fetchCalls[0]!.init?.body))).toEqual({ Username: "edi", Pw: "secret" });
  expect(state.saved).toHaveLength(1);
  expect(state.saved[0]!.userId).toBe(101);
  expect(state.saved[0]!.fields).toMatchObject({
    url: "https://jellyfin.test",
    username: "edi",
    password: "sealed:secret",
    jellyfinUserId: "jellyfin-user",
    name: "Home Jellyfin",
    version: "10.9.0",
  });
  expect(state.saved[0]!.fields.deviceId).toMatch(/^[0-9a-f]{16}$/);
  expect(state.saved[0]!.fields.createdAt).toBeNumber();

  const result = await auth({ userId: 101, ...state.saved[0]!.fields } as never);
  expect(result).toMatchObject({
    kind: "jellyfin",
    base: "https://jellyfin.test",
    userId: "jellyfin-user",
    token: "access-token",
    deviceId: state.saved[0]!.fields.deviceId,
    name: "Home Jellyfin",
  });
  expect(state.fetchCalls).toHaveLength(2);
});

test("a public info failure falls back to the Jellyfin name", async () => {
  state.fetch = [json({ AccessToken: "token", User: { Id: "user" } }), new Error("info offline")];

  await connect(102, { url: "https://jellyfin.test", username: "edi", password: "pw" });

  expect(state.saved[0]!.fields).toMatchObject({ name: "Jellyfin", version: "" });
});

test("authentication refuses an unreadable stored password", async () => {
  await expect(auth(link(103, { password: "tampered" }) as never)).rejects.toMatchObject({
    status: 400,
    key: "musicServerAuthFailed",
  });
  expect(state.fetchCalls).toEqual([]);
});

test("authentication logs in when no token is cached", async () => {
  state.fetch = [json({ AccessToken: "fresh-token", User: { Id: "user" } })];

  const result = await auth(link(104) as never);

  expect(result.token).toBe("fresh-token");
  expect(state.reach).toEqual(["https://jellyfin.test"]);
  expect(state.fetchCalls[0]!.url).toBe("https://jellyfin.test/Users/AuthenticateByName");
});

test("disconnecting removes the link, cached matches and token", async () => {
  state.fetch = [json({ AccessToken: "token", User: { Id: "user" } }), json({ ServerName: "Jellyfin" })];
  await connect(105, { url: "https://jellyfin.test", username: "edi", password: "pw" });
  state.matches.set("jellyfin:105:Artist:Song", []);

  await disconnect(105);

  expect(state.removed).toEqual([105]);
  expect(state.forgotten).toEqual(["jellyfin:105", "jellyfin:105"]);

  state.fetch = [json({ AccessToken: "new-token", User: { Id: "user" } })];
  await auth(link(105) as never);
  expect(state.fetchCalls.at(-1)!.url).toBe("https://jellyfin.test/Users/AuthenticateByName");
});

test("concurrent token misses share one login", async () => {
  state.fetch = [json({ AccessToken: "shared", User: { Id: "user" } })];

  const [first, second] = await Promise.all([auth(link(307) as never), auth(link(307) as never)]);

  expect(first.token).toBe("shared");
  expect(second.token).toBe("shared");
  expect(state.fetchCalls).toHaveLength(1);
});

test("a link to a different server logs in instead of reusing the token", async () => {
  state.fetch = [json({ AccessToken: "first", User: { Id: "user" } })];
  expect((await auth(link(306, { url: "https://one.test" }) as never)).token).toBe("first");
  expect(state.fetchCalls).toHaveLength(1);

  state.fetch = [json({ AccessToken: "second", User: { Id: "user" } })];
  expect((await auth(link(306, { url: "https://two.test" }) as never)).token).toBe("second");
  expect(state.fetchCalls).toHaveLength(2);
});

test("a source search returns our proxy and the album page", async () => {
  state.fetch = [json({ AccessToken: "token", User: { Id: "user" } })];
  await auth(link(201) as never);
  state.fetch = [
    json({
      Items: [
        { Id: "track-1", Name: "Song", AlbumId: "album-1", Artists: ["Artist"], Type: "Audio" },
        { Id: "track-2", Name: "Other", Albums: ["Album"], Artists: ["Someone"], Type: "Audio" },
      ],
    }),
  ];

  const result = await source(link(201) as never, "Artist", "Song");

  expect(result).toEqual({
    proxy: "/api/music/stream?id=track-1",
    albumUrl: "https://jellyfin.test/web/index.html#!/details?id=album-1",
  });
  const search = state.fetchCalls.at(-1)!;
  expect(search.init?.resolved).toBe(reached);
  expect(search.url).toContain("https://jellyfin.test/Items?");
  expect(search.url).toContain("searchTerm=Artist+Song");
  expect(search.url).toContain("includeItemTypes=Audio");

  const before = state.fetchCalls.length;
  expect((await source(link(201) as never, "Artist", "Song")).proxy).toBe("/api/music/stream?id=track-1");
  expect(state.fetchCalls).toHaveLength(before);
});

test("a source search without a match is not found", async () => {
  state.fetch = [json({ AccessToken: "token", User: { Id: "user" } })];
  await auth(link(202) as never);
  state.fetch = [json({ Items: [] })];

  await expect(source(link(202) as never, "Artist", "Song")).rejects.toMatchObject({
    status: 404,
    key: "musicServerNoMatch",
  });
});

test("search errors are reported and rate limits are enforced before a request", async () => {
  state.fetch = [json({ AccessToken: "token", User: { Id: "user" } })];
  await auth(link(203) as never);

  state.fetch = [json({}, 500)];
  await expect(source(link(203) as never, "Artist", "Song")).rejects.toMatchObject({
    status: 502,
    key: "musicServerRequestFailed",
  });

  state.attempt = false;
  await expect(source(link(203) as never, "Artist", "Other")).rejects.toMatchObject({ status: 429 });
});

test("an expired search token is refreshed once and the request retried", async () => {
  state.fetch = [json({ AccessToken: "old-token", User: { Id: "user" } })];
  await auth(link(204) as never);
  state.fetch = [
    json({}, 401),
    json({ AccessToken: "new-token", User: { Id: "user" } }),
    json({ Items: [{ Id: "track-1", Name: "Song", AlbumId: "album", Artists: ["Artist"] }] }),
  ];

  const result = await source(link(204) as never, "Artist", "Song");

  expect(result.proxy).toBe("/api/music/stream?id=track-1");
  expect(state.fetchCalls.map(({ url }) => url)).toEqual([
    "https://jellyfin.test/Users/AuthenticateByName",
    expect.stringContaining("/Items?"),
    "https://jellyfin.test/Users/AuthenticateByName",
    expect.stringContaining("/Items?"),
  ]);
});

test("a search that is still unauthorised after a refresh fails", async () => {
  state.fetch = [json({ AccessToken: "old-token", User: { Id: "user" } })];
  await auth(link(205) as never);
  state.fetch = [json({}, 401), json({ AccessToken: "new-token", User: { Id: "user" } }), json({}, 401)];

  await expect(source(link(205) as never, "Artist", "Song")).rejects.toMatchObject({
    status: 502,
    key: "musicServerRequestFailed",
  });
});

test("streaming passes through partial audio and the source metadata", async () => {
  state.fetch = [json({ AccessToken: "token", User: { Id: "user" } })];
  await auth(link(301) as never);
  state.stream = [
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

  const response = await streamById(link(301) as never, "id with space", "bytes=0-4");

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
  expect(state.streamCalls[0]).toEqual({
    url: expect.stringContaining("/Audio/id%20with%20space/stream?"),
    range: "bytes=0-4",
    resolved: reached,
  });
});

test("streaming maps missing audio and server failures", async () => {
  state.fetch = [json({ AccessToken: "token", User: { Id: "user" } })];
  await auth(link(302) as never);

  state.stream = [new Response(null, { status: 404 })];
  await expect(streamById(link(302) as never, "id", null)).rejects.toMatchObject({
    status: 404,
    key: "musicServerNoMatch",
  });

  state.stream = [new Response(null, { status: 500 })];
  await expect(streamById(link(302) as never, "id", null)).rejects.toMatchObject({
    status: 502,
    key: "musicServerRequestFailed",
  });

  state.stream = [new Error("offline")];
  await expect(streamById(link(302) as never, "id", null)).rejects.toMatchObject({
    status: 502,
    key: "musicServerUnreachable",
  });
});

test("a 416 stream response is passed through", async () => {
  state.fetch = [json({ AccessToken: "token", User: { Id: "user" } })];
  await auth(link(303) as never);
  state.stream = [new Response(null, { status: 416, headers: { "Content-Range": "bytes */10" } })];

  const response = await streamById(link(303) as never, "id", "bytes=20-");

  expect(response.status).toBe(416);
  expect(response.headers.get("content-range")).toBe("bytes */10");
  expect(state.streamCalls[0]!.resolved).toBe(reached);
});

test("an expired stream token is refreshed once", async () => {
  state.fetch = [json({ AccessToken: "old-token", User: { Id: "user" } })];
  await auth(link(304) as never);
  state.fetch = [json({ AccessToken: "new-token", User: { Id: "user" } })];
  state.stream = [new Response(null, { status: 401 }), new Response("audio", { status: 200 })];

  const response = await streamById(link(304) as never, "id", null);

  expect(response.status).toBe(200);
  expect(await response.text()).toBe("audio");
  expect(state.fetchCalls.at(-1)!.url).toBe("https://jellyfin.test/Users/AuthenticateByName");
});

test("streaming reports a private or unreachable server reachability failure", async () => {
  state.fetch = [json({ AccessToken: "token", User: { Id: "user" } })];
  await auth(link(305) as never);
  state.reachError = new HttpError(400, "musicServerPrivateAddress");

  await expect(streamById(link(305) as never, "id", null)).rejects.toMatchObject({
    status: 400,
    key: "musicServerPrivateAddress",
  });
  expect(state.streamCalls).toEqual([]);
});
