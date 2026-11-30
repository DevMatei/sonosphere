import { afterEach, beforeEach, expect, mock, test } from "bun:test";

mock.module("./db/client", () => ({
  db: {},
  pg: {},
  databaseUrl: "postgres://unused",
  preflight: false,
  transact: async () => {
    throw new Error("unexpected transaction");
  },
  retrySql: async () => {
    throw new Error("unexpected query");
  },
  transactRetry: async () => {
    throw new Error("unexpected transaction");
  },
}));

const state = {
  response: new Response(null, { status: 200 }),
  fail: null as Error | null,
  calls: [] as { url: string; init?: RequestInit }[],
};

const { sentryTunnel } = await import(`./sentry-tunnel.ts?test=${crypto.randomUUID()}`);

const originalFetch = globalThis.fetch;

beforeEach(() => {
  state.response = new Response(null, { status: 200 });
  state.fail = null;
  state.calls = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    state.calls.push({ url: String(input), init });
    if (state.fail) throw state.fail;
    return state.response.clone();
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

let nextIp = 1;
const envelope = (dsn: string, payload = '{"event_id":"abc"}') =>
  new TextEncoder().encode(`${JSON.stringify({ dsn })}\n${payload}`);

const post = (body: Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}) => {
  const ip = `198.51.100.${nextIp++}`;
  return new Request("https://sonosphere.test/api/diag", {
    method: "POST",
    headers: { "x-forwarded-for": ip, ...headers },
    body,
  });
};

const validDsn = "https://public-key@rustrak.edideaur.works/2";

test("only accepts POST", async () => {
  for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
    const response = await sentryTunnel(
      new Request("https://sonosphere.test/api/diag", { method, headers: { "x-forwarded-for": `10.0.0.${nextIp++}` } })
    );
    expect(response.status).toBe(405);
    expect(await response.text()).toBe("");
  }
  expect(state.calls).toEqual([]);
});

test("rate limits by client address", async () => {
  const ip = "203.0.113.7";
  for (let i = 0; i < 60; i++) {
    const response = await sentryTunnel(
      new Request("https://sonosphere.test/api/diag", {
        method: "POST",
        headers: { "x-forwarded-for": ip, "content-type": "application/x-sentry-envelope" },
        body: new TextEncoder().encode("not json"),
      })
    );
    expect(response.status).toBe(400);
  }

  const limited = await sentryTunnel(
    new Request("https://sonosphere.test/api/diag", {
      method: "POST",
      headers: { "x-forwarded-for": ip, "content-type": "application/x-sentry-envelope" },
      body: envelope(validDsn),
    })
  );
  expect(limited.status).toBe(429);
  expect(state.calls).toEqual([]);
});

test("refuses an envelope larger than four megabytes", async () => {
  const response = await sentryTunnel(
    new Request("https://sonosphere.test/api/diag", {
      method: "POST",
      headers: { "x-forwarded-for": `10.1.0.${nextIp++}`, "content-length": String(4 * 1024 * 1024 + 1) },
    })
  );
  expect(response.status).toBe(413);
  expect(state.calls).toEqual([]);
});

test("rejects a missing or malformed envelope header", async () => {
  const cases = [
    new TextEncoder().encode("not json\n{}"),
    new TextEncoder().encode("{}\n{}"),
    new TextEncoder().encode(`${JSON.stringify({ dsn: "not a url" })}\n{}`),
  ];
  for (const body of cases) {
    expect((await sentryTunnel(post(body))).status).toBe(400);
  }
  expect(state.calls).toEqual([]);
});

test("only forwards envelopes for the configured Sentry host and project", async () => {
  const cases = [
    "https://key@elsewhere.example/2",
    "https://key@rustrak.edideaur.works/3",
    "https://key@rustrak.edideaur.works/",
    "https://key@rustrak.edideaur.works/2/extra",
  ];
  for (const dsn of cases) {
    expect((await sentryTunnel(post(envelope(dsn)))).status).toBe(400);
  }
  expect(state.calls).toEqual([]);
});

test("forwards a valid envelope with the Sentry auth parameters", async () => {
  const body = envelope(validDsn, '{"event_id":"abc"}\n{"type":"event"}');
  state.response = new Response(null, { status: 202 });

  const response = await sentryTunnel(post(body));
  expect(response.status).toBe(202);
  expect(await response.text()).toBe("");
  expect(state.calls).toHaveLength(1);

  const [call] = state.calls;
  expect(call!.url).toBe("https://rustrak.edideaur.works/api/2/envelope/?sentry_key=public-key&sentry_version=7");
  expect(call!.init?.method).toBe("POST");
  expect(call!.init?.headers).toEqual({ "Content-Type": "application/x-sentry-envelope" });
  expect(call!.init?.signal).toBeInstanceOf(AbortSignal);
  expect(new Uint8Array(call!.init!.body as Uint8Array)).toEqual(body);
});

test("accepts an envelope without a trailing newline", async () => {
  const body = new TextEncoder().encode(JSON.stringify({ dsn: validDsn }));
  const response = await sentryTunnel(post(body));
  expect(response.status).toBe(200);
  expect(state.calls).toHaveLength(1);
});

test("passes through an upstream error status", async () => {
  state.response = new Response("upstream", { status: 500 });
  expect((await sentryTunnel(post(envelope(validDsn)))).status).toBe(500);
});

test("answers 502 when Sentry cannot be reached", async () => {
  state.fail = new Error("connection refused");
  const response = await sentryTunnel(post(envelope(validDsn)));
  expect(response.status).toBe(502);
  expect(await response.text()).toBe("");
});

test("uses the first forwarded address for the rate limit", async () => {
  const body = envelope(validDsn);
  const response = await sentryTunnel(
    new Request("https://sonosphere.test/api/diag", {
      method: "POST",
      headers: { "x-forwarded-for": "192.0.2.10, 192.0.2.11", "content-type": "application/x-sentry-envelope" },
      body,
    })
  );
  expect(response.status).toBe(200);
  expect(state.calls).toHaveLength(1);
});
