import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { now } from "../util";

class HttpError extends Error {
  constructor(
    public status: number,
    public key: string,
    public retryAfter = 0
  ) {
    super(key);
  }
}

const state = {
  appId: 3 as number | null,
  sessionUserId: 7 as number | null,
  user: { id: 7, username: "alice", banned: false } as { id: number; username: string; banned: boolean } | null,
  relayLimited: false,
  compatWait: null as Response | null,
  relayBusy: null as Response | null,
  fetch: null as null | ((input: string | URL | Request, init?: RequestInit) => Promise<Response>),
  fetchCalls: [] as { url: string; init: RequestInit }[],
  scrobbles: [] as { userId: number; inputs: Record<string, unknown>[]; source: string }[],
  scrobbleDelay: 0,
  activeScrobbles: 0,
  maxActiveScrobbles: 0,
  nowPlaying: [] as { userId: number; track: Record<string, unknown> }[],
  resolved: [] as Record<string, unknown>[],
  loved: [] as { userId: number; trackId: number; loved: boolean }[],
  submitCalls: [] as Record<string, unknown>[],
  validateCalls: [] as { search: string; authorization: string | null }[],
  validate: null as Response | null,
  submit: null as Response | null,
  throttleCalls: [] as { key: string; max: number; seconds: number }[],
  captures: [] as unknown[],
};

const store = { setNowPlaying: async () => null, scrobbleMany: async () => [], saveRecordingMbids: async () => {} };
const mirrorStore = { queue: async () => 1, accept: async () => {}, drop: async () => {} };

mock.module("@sentry/bun", () => ({ captureException: (error: unknown) => state.captures.push(error) }));
mock.module("../http", () => ({
  HttpError,
  ipOf: (req: Request) => req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local",
  readCapped: async (req: Request, max: number) => {
    const data = new Uint8Array(await req.arrayBuffer());
    if (Number(req.headers.get("content-length")) > max || data.byteLength > max) return null;
    return data;
  },
  throttle: async (key: string, max: number, seconds: number) => {
    state.throttleCalls.push({ key, max, seconds });
    if (state.relayLimited) throw new HttpError(429, "tooManyRequestsTryAgain", 5);
  },
}));
mock.module("../kv", () => ({}));
mock.module("../catalog/repo", () => ({
  findTrack: async (artist: string, track: string) =>
    artist === "Glass Harbor" && track === "Echoes" ? { id: 13, title: track, artist } : null,
}));
mock.module("../listening/repo", () => ({
  setLoved: async (userId: number, trackId: number, loved: boolean) => state.loved.push({ userId, trackId, loved }),
}));
mock.module("../listening/service", () => ({
  resolve: async (track: Record<string, unknown>) => {
    state.resolved.push(track);
    return track.artist === "Glass Harbor" && track.track === "Echoes" ? { trackId: 13 } : null;
  },
  scrobbleMany: async (userId: number, inputs: Record<string, unknown>[], source: string) => {
    state.activeScrobbles++;
    state.maxActiveScrobbles = Math.max(state.maxActiveScrobbles, state.activeScrobbles);
    if (state.scrobbleDelay) await Bun.sleep(state.scrobbleDelay);
    state.scrobbles.push({ userId, inputs, source });
    state.activeScrobbles--;
    return inputs.map(() => ({ accepted: true, id: 1, artistId: 2, trackId: 3, albumId: null }));
  },
  setNowPlaying: async (userId: number, track: Record<string, unknown>) => {
    state.nowPlaying.push({ userId, track });
    return { trackId: 13 };
  },
}));
mock.module("../apps/repo", () => ({
  appIdByKey: async (key: string) => (key === "relay" ? state.appId : null),
}));
mock.module("../users/repo", () => ({
  findById: async (id: number) => (state.user?.id === id ? state.user : null),
}));
mock.module("../listenbrainz/store", () => ({ submissionStore: store }));
mock.module("../listenbrainz/mirrors", () => ({ relayMirrorStore: mirrorStore }));
mock.module("../listenbrainz/relay", () => ({
  relayPreflight: () =>
    new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
      },
    }),
  relayJson: (status: number, body: Record<string, unknown>, upstream?: Headers) => {
    const headers = new Headers({ "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
    const retry = upstream?.get("retry-after");
    if (retry) headers.set("Retry-After", retry);
    return new Response(JSON.stringify(body), { status, headers });
  },
  relayError: (status: number, key: string, _params?: unknown, upstream?: Headers) => {
    const headers = new Headers({ "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
    const retry = upstream?.get("retry-after");
    if (retry) headers.set("Retry-After", retry);
    if ((status === 502 || status === 503) && !headers.has("Retry-After")) headers.set("Retry-After", "30");
    return new Response(JSON.stringify({ code: status, error: key }), { status, headers });
  },
  proxyValidateToken: (search: string, authorization: string | null) => {
    state.validateCalls.push({ search, authorization });
    return state.validate ?? new Response('{"valid":true}', { status: 200 });
  },
  submitRelayListen: async (
    userId: number,
    submission: unknown,
    authorization: string,
    json: string,
    submissionStore: unknown,
    fetchImpl: unknown,
    onError: unknown,
    relayMirrorStore: unknown
  ) => {
    state.submitCalls.push({
      userId,
      submission,
      authorization,
      json,
      submissionStore,
      fetchImpl,
      onError,
      relayMirrorStore,
    });
    return state.submit ?? new Response('{"status":"ok"}', { status: 200 });
  },
}));
mock.module("./repo", () => ({
  sessionUserStatus: async (key: string, appId: number) =>
    key === "session-key" && appId === state.appId && state.sessionUserId && state.user
      ? { id: state.user.id, banned: state.user.banned }
      : null,
}));
mock.module("./routes", () => ({
  throttled: async (key: string) => (key.startsWith("relay:") ? state.relayBusy : state.compatWait),
}));
mock.module("./service", () => ({
  scrobbleInputs: (p: Record<string, unknown>) => {
    const idx =
      p.artist !== undefined
        ? [""]
        : Array.from({ length: 50 }, (_, i) => `[${i}]`).filter((i) => p["artist" + i] !== undefined);
    return idx.map((i) => ({
      artist: p["artist" + i],
      track: p["track" + i],
      album: p["album" + i],
      timestamp: p["timestamp" + i],
      duration: p["duration" + i],
    }));
  },
}));

const { handleRelay } = await import("./relay");
const originalFetch = globalThis.fetch;

function request(path: string, init?: RequestInit) {
  return handleRelay(new Request(`https://sonosphere.test${path}`, init));
}

function listenBody(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    listen_type: "single",
    payload: [
      {
        listened_at: now() - 100,
        track_metadata: { artist_name: "Glass Harbor", track_name: "Echoes", release_name: "Tides" },
      },
    ],
    ...overrides,
  });
}

beforeEach(() => {
  state.appId = 3;
  state.sessionUserId = 7;
  state.user = { id: 7, username: "alice", banned: false };
  state.relayLimited = false;
  state.compatWait = null;
  state.relayBusy = null;
  state.fetch = null;
  state.fetchCalls = [];
  state.scrobbles = [];
  state.scrobbleDelay = 0;
  state.activeScrobbles = 0;
  state.maxActiveScrobbles = 0;
  state.nowPlaying = [];
  state.resolved = [];
  state.loved = [];
  state.submitCalls = [];
  state.validateCalls = [];
  state.validate = null;
  state.submit = null;
  state.throttleCalls = [];
  state.captures = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    state.fetchCalls.push({ url: String(input), init: init ?? {} });
    if (!state.fetch) throw new Error("no fake fetch");
    return state.fetch(input, init);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("ListenBrainz preflight needs no credentials", async () => {
  const response = await request("/2.0/whatever/1/submit-listens", { method: "OPTIONS" });
  expect(response.status).toBe(204);
  expect(response.headers.get("Access-Control-Allow-Methods")).toBe("GET, POST, OPTIONS");
  expect(state.submitCalls).toEqual([]);
});

test("ListenBrainz relay rejects an unknown token and a missing application", async () => {
  const unknown = await request("/2.0/unknown/1/submit-listens", {
    method: "POST",
    headers: { Authorization: "Token secret" },
    body: listenBody(),
  });
  expect(unknown.status).toBe(401);
  expect(await unknown.json()).toEqual({ code: 401, error: "invalidAuthorizationToken" });

  state.appId = null;
  const missing = await request("/2.0/session-key/1/submit-listens", {
    method: "POST",
    headers: { Authorization: "Token secret" },
    body: listenBody(),
  });
  expect(missing.status).toBe(401);
});

test("ListenBrainz submit-listens enforces method, authorization and size", async () => {
  const get = await request("/2.0/session-key/1/submit-listens", { headers: { Authorization: "Token secret" } });
  expect(get.status).toBe(405);
  expect(get.headers.get("Allow")).toBe("POST");

  const unauthorized = await request("/2.0/session-key/1/submit-listens", { method: "POST", body: listenBody() });
  expect(unauthorized.status).toBe(400);

  const huge = await request("/2.0/session-key/1/submit-listens", {
    method: "POST",
    headers: { Authorization: "Token secret", "content-length": String(64 * 1024 + 1) },
    body: listenBody(),
  });
  expect(huge.status).toBe(413);
  expect(await huge.json()).toEqual({ code: 413, error: "Request too large" });
});

test("a malformed ListenBrainz submission is a relay error", async () => {
  const response = await request("/2.0/session-key/1/submit-listens", {
    method: "POST",
    headers: { Authorization: "Token secret", "content-type": "application/json" },
    body: '{"listen_type":"single"}',
  });

  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ code: 400 });
});

test("a valid ListenBrainz submission is forwarded with the relay stores", async () => {
  state.submit = new Response('{"status":"ok"}', { status: 200 });
  const body = listenBody();

  const response = await request("/2.0/session-key/1/submit-listens", {
    method: "POST",
    headers: { Authorization: "Token secret", "content-type": "application/json" },
    body,
  });

  expect(response.status).toBe(200);
  expect(state.submitCalls).toHaveLength(1);
  expect(state.submitCalls[0]).toMatchObject({
    userId: 7,
    authorization: "Token secret",
    json: body,
    submissionStore: store,
    relayMirrorStore: mirrorStore,
  });
  expect((state.submitCalls[0]!.submission as { listens: unknown[] }).listens).toHaveLength(1);
});

test("validate-token is proxied with its query and authorization", async () => {
  const response = await request("/2.0/session-key/1/validate-token?token=lb-token", {
    headers: { Authorization: "Token secret" },
  });
  expect(response.status).toBe(200);
  expect(state.validateCalls).toEqual([{ search: "?token=lb-token", authorization: "Token secret" }]);

  const post = await request("/2.0/session-key/1/validate-token", { method: "POST" });
  expect(post.status).toBe(405);
  expect(post.headers.get("Allow")).toBe("GET");

  const unauthorized = await request("/2.0/session-key/1/validate-token");
  expect(unauthorized.status).toBe(400);
});

test("the outbound relay limit is reported with its wait", async () => {
  state.relayLimited = true;
  const response = await request("/2.0/session-key/1/validate-token", {
    headers: { Authorization: "Token secret" },
  });

  expect(response.status).toBe(429);
  expect(response.headers.get("Retry-After")).toBe("5");
  expect(state.throttleCalls).toEqual([{ key: "relay-lb:7", max: 1, seconds: 1 }]);
});

test("the Last.fm relay refuses an unknown link", async () => {
  state.sessionUserId = null;
  const response = await request("/2.0/session-key/2.0/?method=track.scrobble&format=json");
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({
    error: 9,
    message: "Invalid relay link - create a new one in your Sonosphere settings",
  });
  expect(state.fetchCalls).toEqual([]);
});

test("a compat throttle applies to the Last.fm relay", async () => {
  state.compatWait = new Response(JSON.stringify({ error: 29, message: "slow down" }), { status: 429 });
  const response = await request("/2.0/session-key/2.0/?method=track.scrobble&format=json");
  expect(response.status).toBe(429);
  expect(state.fetchCalls).toEqual([]);
});

test("the per-user relay throttle applies after the link is known", async () => {
  state.relayBusy = new Response(JSON.stringify({ error: 29, message: "slow down" }), {
    status: 429,
    headers: { "retry-after": "5" },
  });
  const response = await request("/2.0/session-key/2.0/?method=track.scrobble&format=json");
  expect(response.status).toBe(429);
  expect(response.headers.get("Retry-After")).toBe("5");
  expect(state.fetchCalls).toEqual([]);
});

test("a banned relay user is refused", async () => {
  state.user = { id: 7, username: "alice", banned: true };
  const response = await request("/2.0/session-key/2.0/?method=track.scrobble&format=json");
  expect(response.status).toBe(403);
});

test("the Last.fm relay forwards the call and mirrors an accepted scrobble", async () => {
  state.fetch = async () =>
    new Response('<?xml version="1.0"?><lfm status="ok"><scrobbles accepted="1"></scrobbles></lfm>', {
      status: 200,
      headers: { "content-type": "text/xml; charset=utf-8" },
    });

  const response = await request("/2.0/session-key/2.0/?method=track.scrobble&api_key=user-key&format=json", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "Player 1.0" },
    body: "method=track.scrobble&artist=Glass+Harbor&track=Echoes&timestamp=1700000000",
  });

  expect(response.status).toBe(200);
  expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.text()).toContain('status="ok"');

  expect(state.fetchCalls).toHaveLength(1);
  expect(state.fetchCalls[0]!.url).toBe(
    "https://ws.audioscrobbler.com/2.0/?method=track.scrobble&api_key=user-key&format=json"
  );
  expect(state.fetchCalls[0]!.init).toMatchObject({
    method: "POST",
    body: "method=track.scrobble&artist=Glass+Harbor&track=Echoes&timestamp=1700000000",
    redirect: "error",
  });
  const headers = new Headers(state.fetchCalls[0]!.init.headers);
  expect(headers.get("Content-Type")).toBe("application/x-www-form-urlencoded");
  expect(headers.get("User-Agent")).toBe("Player 1.0");

  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(state.scrobbles).toEqual([
    {
      userId: 7,
      inputs: [
        { artist: "Glass Harbor", track: "Echoes", album: undefined, timestamp: "1700000000", duration: undefined },
      ],
      source: "relay",
    },
  ]);
});

test("read-only Last.fm calls expose the first chunk before the upstream body finishes", async () => {
  const finish = Promise.withResolvers<void>();
  const encoder = new TextEncoder();
  state.fetch = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode("<lfm>"));
          void finish.promise.then(() => {
            controller.enqueue(encoder.encode("</lfm>"));
            controller.close();
          });
        },
      })
    );
  try {
    const response = await request("/2.0/session-key/2.0/?method=album.getinfo");
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toBe("<lfm>");
    finish.resolve();
    expect(decoder.decode((await reader.read()).value)).toBe("</lfm>");
    expect((await reader.read()).done).toBe(true);
    expect(state.scrobbles).toHaveLength(0);
  } finally {
    finish.resolve();
  }
});

test("relay mirror writes run with bounded concurrency", async () => {
  state.scrobbleDelay = 10;
  state.fetch = async () => new Response('<lfm status="ok"></lfm>', { status: 200 });

  const responses = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      request("/2.0/session-key/2.0/?method=track.scrobble&format=json", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: `method=track.scrobble&artist=Glass+Harbor&track=Echoes&timestamp=${1700000000 + i}`,
      })
    )
  );

  expect(responses.every((response) => response.status === 200)).toBe(true);
  for (let i = 0; i < 100 && state.scrobbles.length < 6; i++) await Bun.sleep(5);
  expect(state.scrobbles).toHaveLength(6);
  expect(state.maxActiveScrobbles).toBeLessThanOrEqual(2);
});

test("now playing, loved and unloved relays are mirrored", async () => {
  state.fetch = async () => new Response('<lfm status="ok"></lfm>', { status: 200 });

  for (const [method, extra] of [
    ["track.updatenowplaying", "artist=Glass+Harbor&track=Echoes"],
    ["track.love", "artist=Glass+Harbor&track=Echoes"],
    ["track.unlove", "artist=Glass+Harbor&track=Echoes"],
  ] as const) {
    const response = await request(`/2.0/session-key/2.0/?method=${method}&format=json`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: `method=${method}&${extra}`,
    });
    expect(response.status).toBe(200);
  }

  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(state.nowPlaying).toEqual([{ userId: 7, track: expect.objectContaining({ track: "Echoes" }) }]);
  expect(state.resolved).toEqual([expect.objectContaining({ track: "Echoes" })]);
  expect(state.loved).toEqual([
    { userId: 7, trackId: 13, loved: true },
    { userId: 7, trackId: 13, loved: false },
  ]);
});

test("a rejected upstream scrobble is passed through without being mirrored", async () => {
  state.fetch = async () =>
    new Response('<lfm status="failed"><error code="6">Track not found</error></lfm>', {
      status: 200,
      headers: { "content-type": "text/xml" },
    });

  const response = await request("/2.0/session-key/2.0/?method=track.scrobble", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "method=track.scrobble&artist=Glass+Harbor&track=Echoes",
  });

  expect(response.status).toBe(200);
  expect(await response.text()).toContain('status="failed"');
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(state.scrobbles).toEqual([]);
});

test("an unreachable Last.fm returns a temporary error", async () => {
  state.fetch = async () => {
    throw new Error("connect ECONNREFUSED");
  };

  const response = await request("/2.0/session-key/2.0/?method=track.scrobble&format=json");
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: 16, message: "Last.fm could not be reached. Please try again" });
});

test("an oversized Last.fm request is refused before forwarding", async () => {
  const response = await request("/2.0/session-key/2.0/?method=track.scrobble&format=json", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "content-length": String(64 * 1024 + 1) },
    body: "method=track.scrobble",
  });

  expect(response.status).toBe(413);
  expect(await response.json()).toEqual({ error: 6, message: "Request too large" });
  expect(state.fetchCalls).toEqual([]);
});

test("unexpected paths are treated as an empty Last.fm relay call", async () => {
  state.sessionUserId = null;
  const response = await request("/2.0/session-key/1/other");
  expect(response.status).toBe(403);
  expect(state.submitCalls).toEqual([]);
});
