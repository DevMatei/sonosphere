import { expect, test } from "bun:test";
import {
  forwardSubmission,
  LISTENBRAINZ_SUBMIT_URL,
  LISTENBRAINZ_TIMEOUT_MS,
  LISTENBRAINZ_USER_AGENT,
  LISTENBRAINZ_VALIDATE_URL,
  proxyValidateToken,
  relayPreflight,
  submitRelayListen,
} from "./relay";
import { parseSubmission, type SubmissionStore } from "./submissions";

const RECORDING_MBID = "33333333-3333-4333-8333-333333333333";
const JSON_BODY = JSON.stringify({
  listen_type: "single",
  payload: [
    {
      listened_at: 1_700_000_000,
      track_metadata: {
        artist_name: "Artist",
        track_name: "Track",
        additional_info: { recording_mbid: RECORDING_MBID },
      },
    },
  ],
});

function fakeFetch(response: Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return response;
  }) as typeof fetch;
  return { calls, fetchImpl };
}

function fakeStore() {
  const calls: { source: string; userId: number }[] = [];
  const store: SubmissionStore = {
    async setNowPlaying() {
      return { trackId: 3 };
    },
    async scrobbleMany(userId, _inputs, source) {
      calls.push({ source, userId });
      return [{ accepted: true, id: 1, artistId: 2, trackId: 3, albumId: null }];
    },
    async saveRecordingMbids() {},
  };
  return { calls, store };
}

test("answers ListenBrainz relay preflight without credentials", () => {
  const response = relayPreflight();
  expect(response.status).toBe(204);
  expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  expect(response.headers.get("Access-Control-Allow-Methods")).toBe("GET, POST, OPTIONS");
  expect(response.headers.get("Access-Control-Allow-Headers")).toContain("Authorization");
  expect(response.headers.get("Cache-Control")).toBe("no-store");
});

test("forwards only authorization and JSON to the fixed ListenBrainz URL", async () => {
  const upstream = new Response('{"status":"ok"}', {
    status: 201,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Retry-After": "2",
      "X-RateLimit-Limit": "100",
      "X-RateLimit-Remaining": "99",
      "X-RateLimit-Reset": "1700000600",
      "X-RateLimit-Reset-In": "60",
      "Set-Cookie": "do-not-forward=1",
    },
  });
  const { calls, fetchImpl } = fakeFetch(upstream);
  const result = await forwardSubmission("Token secret", JSON_BODY, fetchImpl);
  expect(result.accepted).toBe(true);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.url).toBe(LISTENBRAINZ_SUBMIT_URL);
  const init = calls[0]!.init;
  expect(init.method).toBe("POST");
  expect(init.body).toBe(JSON_BODY);
  expect(init.redirect).toBe("error");
  expect(init.credentials).toBe("omit");
  expect(init.signal).toBeInstanceOf(AbortSignal);
  expect(LISTENBRAINZ_TIMEOUT_MS).toBe(15_000);
  const headers = new Headers(init.headers);
  expect(headers.get("Authorization")).toBe("Token secret");
  expect(headers.get("Content-Type")).toBe("application/json");
  expect(headers.get("User-Agent")).toBe(LISTENBRAINZ_USER_AGENT);
  expect(headers.has("Cookie")).toBe(false);
  expect(headers.has("Host")).toBe(false);
  if (!result.accepted) throw new Error("Expected upstream acceptance");
  expect(result.response.status).toBe(201);
  expect(await result.response.text()).toBe('{"status":"ok"}');
  expect(result.response.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
  expect(result.response.headers.get("Retry-After")).toBe("2");
  expect(result.response.headers.get("X-RateLimit-Limit")).toBe("100");
  expect(result.response.headers.get("X-RateLimit-Remaining")).toBe("99");
  expect(result.response.headers.get("X-RateLimit-Reset")).toBe("1700000600");
  expect(result.response.headers.get("X-RateLimit-Reset-In")).toBe("60");
  expect(result.response.headers.get("Set-Cookie")).toBeNull();
  expect(result.response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  expect(result.response.headers.get("Cache-Control")).toBe("no-store");
});

test("passes through upstream failures without accepting them", async () => {
  for (const status of [401, 429, 500]) {
    const body = JSON.stringify({ code: status, error: "upstream failure" });
    const { fetchImpl } = fakeFetch(
      new Response(body, { status, headers: { "Content-Type": "application/json", "Retry-After": "12" } })
    );
    const result = await forwardSubmission("Token secret", JSON_BODY, fetchImpl);
    expect(result.accepted).toBe(false);
    expect(result.response.status).toBe(status);
    expect(await result.response.text()).toBe(body);
    expect(result.response.headers.get("Retry-After")).toBe("12");
  }
});

test("rejects malformed success responses", async () => {
  for (const [status, body] of [
    [200, "not json"],
    [200, "{}"],
    [200, '{"status":"failed"}'],
    [200, "[]"],
    [204, ""],
  ] as const) {
    const { fetchImpl } = fakeFetch(new Response(body, { status }));
    const result = await forwardSubmission("Token secret", JSON_BODY, fetchImpl);
    expect(result.accepted).toBe(false);
    expect(result.response.status).toBe(502);
    expect(result.response.headers.get("Retry-After")).toBe("30");
  }
});

test("returns a temporary failure when ListenBrainz cannot be reached", async () => {
  const fetchImpl = (async () => {
    throw new DOMException("timed out", "TimeoutError");
  }) as unknown as typeof fetch;
  const result = await forwardSubmission("Token secret", JSON_BODY, fetchImpl);
  expect(result.accepted).toBe(false);
  expect(result.response.status).toBe(503);
  expect(result.response.headers.get("Retry-After")).toBe("30");
});

test("mirrors accepted relay listens locally with source relay", async () => {
  const submission = parseSubmission(JSON.parse(JSON_BODY), { at: 1_700_000_000 });
  const { fetchImpl } = fakeFetch(new Response('{"status":"ok"}', { status: 200 }));
  const { calls, store } = fakeStore();
  const response = await submitRelayListen(7, submission, "Token secret", JSON_BODY, store, fetchImpl);
  expect(response.status).toBe(200);
  expect(calls).toEqual([{ source: "relay", userId: 7 }]);
});

test("returns a temporary failure after upstream acceptance if the local mirror fails", async () => {
  const submission = parseSubmission(JSON.parse(JSON_BODY), { at: 1_700_000_000 });
  const { fetchImpl } = fakeFetch(
    new Response('{"status":"ok"}', { status: 200, headers: { "X-RateLimit-Remaining": "98" } })
  );
  const { store } = fakeStore();
  store.scrobbleMany = async () => {
    throw new Error("local write failed");
  };
  const errors: unknown[] = [];
  const response = await submitRelayListen(7, submission, "Token secret", JSON_BODY, store, fetchImpl, (e) => {
    errors.push(e);
  });
  expect(response.status).toBe(503);
  expect(errors).toHaveLength(1);
  expect(response.headers.get("Retry-After")).toBe("30");
  expect(response.headers.get("X-RateLimit-Remaining")).toBe("98");
});

test("queues a durable mirror and returns once the drain can claim it", async () => {
  const submission = parseSubmission(JSON.parse(JSON_BODY), { at: 1_700_000_000 });
  const events: string[] = [];
  const mirrors = {
    async queue() {
      events.push("queue");
      return 11;
    },
    async accept(id: number) {
      events.push(`accept:${id}`);
    },
    async drop(id: number) {
      events.push(`drop:${id}`);
    },
  };
  const fetchImpl = (async () => {
    events.push("forward");
    return new Response('{"status":"ok"}', { status: 200 });
  }) as unknown as typeof fetch;
  const { store, calls } = fakeStore();
  const response = await submitRelayListen(
    7,
    submission,
    "Token secret",
    JSON_BODY,
    store,
    fetchImpl,
    undefined,
    mirrors
  );
  expect(response.status).toBe(200);
  expect(events).toEqual(["queue", "forward", "accept:11"]);
  expect(calls).toEqual([]);
});

test("falls back to writing locally if the queued mirror cannot be accepted", async () => {
  const submission = parseSubmission(JSON.parse(JSON_BODY), { at: 1_700_000_000 });
  const events: string[] = [];
  const mirrors = {
    async queue() {
      events.push("queue");
      return 12;
    },
    async accept(id: number) {
      events.push(`accept:${id}`);
      throw new Error("database write failed");
    },
    async drop(id: number) {
      events.push(`drop:${id}`);
    },
  };
  const fetchImpl = (async () => new Response('{"status":"ok"}', { status: 200 })) as unknown as typeof fetch;
  const { store, calls } = fakeStore();
  const response = await submitRelayListen(
    7,
    submission,
    "Token secret",
    JSON_BODY,
    store,
    fetchImpl,
    undefined,
    mirrors
  );
  expect(response.status).toBe(200);
  expect(calls).toEqual([{ source: "relay", userId: 7 }]);
  expect(events).toEqual(["queue", "accept:12", "drop:12"]);
});

test("drops the queued mirror when ListenBrainz rejects the submission", async () => {
  const submission = parseSubmission(JSON.parse(JSON_BODY), { at: 1_700_000_000 });
  const events: string[] = [];
  const mirrors = {
    async queue() {
      events.push("queue");
      return 13;
    },
    async accept(id: number) {
      events.push(`accept:${id}`);
    },
    async drop(id: number) {
      events.push(`drop:${id}`);
    },
  };
  const { fetchImpl } = fakeFetch(new Response('{"code":401}', { status: 401 }));
  const { store } = fakeStore();
  const response = await submitRelayListen(
    7,
    submission,
    "Token secret",
    JSON_BODY,
    store,
    fetchImpl,
    undefined,
    mirrors
  );
  expect(response.status).toBe(401);
  expect(events).toEqual(["queue", "drop:13"]);
});

test("proxies validate-token with its query and authorization but no client cookies or Host", async () => {
  const { calls, fetchImpl } = fakeFetch(
    new Response('{"code":200,"message":"Token valid.","valid":true,"user_name":"listener"}', {
      status: 200,
      headers: { "Content-Type": "application/json", "X-RateLimit-Remaining": "97" },
    })
  );
  const response = await proxyValidateToken("?token=listenbrainz-token", "Token secret", fetchImpl);
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('"valid":true');
  expect(response.headers.get("X-RateLimit-Remaining")).toBe("97");
  expect(calls).toHaveLength(1);
  expect(calls[0]!.url).toBe(LISTENBRAINZ_VALIDATE_URL + "?token=listenbrainz-token");
  expect(calls[0]!.init.method).toBe("GET");
  expect(calls[0]!.init.body).toBeUndefined();
  expect(calls[0]!.init.redirect).toBe("error");
  expect(calls[0]!.init.credentials).toBe("omit");
  const headers = new Headers(calls[0]!.init.headers);
  expect(headers.get("Authorization")).toBe("Token secret");
  expect(headers.get("User-Agent")).toBe(LISTENBRAINZ_USER_AGENT);
  expect(headers.has("Content-Type")).toBe(false);
  expect(headers.has("Cookie")).toBe(false);
  expect(headers.has("Host")).toBe(false);
});

test("validate-token can use the upstream query token without an authorization header", async () => {
  const { calls, fetchImpl } = fakeFetch(new Response('{"valid":false}', { status: 200 }));
  await proxyValidateToken("?token=listenbrainz-token", null, fetchImpl);
  expect(new Headers(calls[0]!.init.headers).has("Authorization")).toBe(false);
});

test("returns upstream success when a retried ListenBrainz submission is already mirrored", async () => {
  const submission = parseSubmission(JSON.parse(JSON_BODY), { at: 1_700_000_000 });
  const { store } = fakeStore();
  let writes = 0;
  store.scrobbleMany = async () => {
    writes++;
    if (writes === 1) return [{ accepted: true, id: 1, artistId: 2, trackId: 3, albumId: null }];
    return [{ accepted: false, reason: "duplicateScrobble", trackId: 3 }];
  };

  for (const _attempt of [1, 2]) {
    const { calls, fetchImpl } = fakeFetch(Response.json({ status: "ok" }));
    const response = await submitRelayListen(7, submission, "Token fixture", JSON_BODY, store, fetchImpl);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
    expect(calls).toHaveLength(1);
  }
  expect(writes).toBe(2);
});
