import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "./http";
import { tr } from "./i18n";

const member = {
  id: 7,
  username: "member",
  emailVerifiedAt: 1,
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
  theme: null,
} as unknown as Viewer;

const state = {
  user: member as Viewer | null,
  actor: member as Viewer | null,
  viewerError: null as Error | null,
  staff: false,
  attemptResult: true,
  attemptCalls: [] as unknown[][],
  hitsWait: 0,
  hitsCalls: [] as unknown[][],
  hitWindowsWait: 0,
  hitWindowsCalls: [] as unknown[][],
  rateWaits: [] as number[],
  rateCalls: [] as unknown[][],
  audits: [] as { actor: Viewer; entry: Record<string, unknown> }[],
};

mock.module("./auth/session", () => ({
  viewerOf: async () => {
    if (state.viewerError) throw state.viewerError;
    return { user: state.user, actor: state.actor };
  },
  impersonating: (user: Viewer | null, actor: Viewer | null) => !!user && !!actor && user.id !== actor.id,
  tokenOf: () => "",
}));
mock.module("./kv", () => ({
  attempt: async (...args: unknown[]) => {
    state.attemptCalls.push(args);
    return state.attemptResult;
  },
  hits: async (...args: unknown[]) => {
    state.hitsCalls.push(args);
    return state.hitsWait;
  },
  hitWindows: async (...args: unknown[]) => {
    state.hitWindowsCalls.push(args);
    return state.hitWindowsWait;
  },
  rateWindows: async (...args: unknown[]) => {
    state.rateCalls.push(args);
    return state.rateWaits;
  },
}));
mock.module("./site/roles", () => ({
  isStaff: () => state.staff,
}));
mock.module("./site/audit", () => ({
  audit: async (actor: Viewer, entry: Record<string, unknown>) => {
    state.audits.push({ actor, entry });
  },
}));

const previousTrustedOrigins = process.env.TRUSTED_ORIGINS;
process.env.TRUSTED_ORIGINS = "https://trusted.example, other.example,not a host";
const http = (await import(`./http.ts?test=${crypto.randomUUID()}`)) as typeof import("./http");
const {
  HttpError,
  Router,
  bad,
  bool,
  crossSite,
  fail,
  int,
  ipOf,
  limit,
  limitWindows,
  missing,
  oneOf,
  paging,
  readCapped,
  throttle,
} = http;

const url = (path: string) => new URL(`https://sonosphere.test${path}`);

const handle = (router: InstanceType<typeof Router>, path: string, init?: RequestInit) =>
  router.handle(new Request(`https://sonosphere.test${path}`, init));

const json = async (response: Response) => (await response.json()) as Record<string, unknown>;

beforeEach(() => {
  state.user = member;
  state.actor = member;
  state.viewerError = null;
  state.staff = false;
  state.attemptResult = true;
  state.attemptCalls = [];
  state.hitsWait = 0;
  state.hitsCalls = [];
  state.hitWindowsWait = 0;
  state.hitWindowsCalls = [];
  state.rateWaits = [];
  state.rateCalls = [];
  state.audits = [];
});

afterAll(() => {
  if (previousTrustedOrigins === undefined) delete process.env.TRUSTED_ORIGINS;
  else process.env.TRUSTED_ORIGINS = previousTrustedOrigins;
});

test("dispatches GET requests with query, params, headers and viewer", async () => {
  const router = new Router();
  let seen: Record<string, unknown> = {};
  router.get("/api/things/:id", (c) => {
    seen = {
      method: c.req.method,
      path: c.url.pathname,
      q: c.q.get("x"),
      params: c.params,
      userId: c.user?.id,
      actorId: c.actor?.id,
      body: c.body,
    };
    return { ok: true };
  });

  const response = await handle(router, "/api/things/a%20b?x=1");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await json(response)).toEqual({ ok: true });
  expect(seen).toEqual({
    method: "GET",
    path: "/api/things/a%20b",
    q: "1",
    params: ["a b"],
    userId: 7,
    actorId: 7,
    body: {},
  });
});

test("supports every registered method and a router prefix", async () => {
  const router = new Router({ prefix: "/api" });
  router.get("/thing", () => ({ method: "GET" }));
  router.post("/thing", () => ({ method: "POST" }));
  router.patch("/thing", () => ({ method: "PATCH" }));
  router.delete("/thing", () => ({ method: "DELETE" }));

  for (const method of ["GET", "POST", "PATCH", "DELETE"]) {
    const response = await handle(router, "/api/thing", { method });
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({ method });
  }
  expect((await handle(router, "/api/thing", { method: "PUT" })).status).toBe(404);
  expect((await handle(router, "/thing")).status).toBe(404);
});

test("includes routes from another router", async () => {
  const child = new Router();
  child.get("/api/child", () => ({ child: true }));
  const parent = new Router();
  parent.get("/api/parent", () => ({ parent: true }));
  parent.include(child);

  expect(await json(await handle(parent, "/api/child"))).toEqual({ child: true });
  expect(await json(await handle(parent, "/api/parent"))).toEqual({ parent: true });
});

test("parses JSON bodies and ignores non-JSON bodies", async () => {
  const router = new Router();
  router.post("/api/echo", (c) => c.body);

  const parsed = await handle(router, "/api/echo", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "OK Computer", count: 2 }),
  });
  expect(await json(parsed)).toEqual({ title: "OK Computer", count: 2 });

  const plain = await handle(router, "/api/echo", {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: "hello",
  });
  expect(await json(plain)).toEqual({});

  const nullBody = await handle(router, "/api/echo", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "null",
  });
  expect(await json(nullBody)).toEqual({});
});

test("rejects invalid JSON and non-object JSON", async () => {
  const router = new Router();
  router.post("/api/echo", (c) => c.body);

  for (const body of ["{", "[]", '"text"', "42"]) {
    const response = await handle(router, "/api/echo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    expect(response.status).toBe(400);
    expect((await json(response)).error).toBe(tr("en", "errors.invalidJsonBody"));
  }
});

test("rejects JSON bodies over the route limit before calling the handler", async () => {
  const router = new Router();
  let called = false;
  router.post(
    "/api/small",
    (c) => {
      called = true;
      return c.body;
    },
    { bodyLimit: 10 }
  );

  const response = await handle(router, "/api/small", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ long: "body" }),
  });
  expect(response.status).toBe(413);
  expect((await json(response)).error).toBe(tr("en", "errors.payloadTooLarge"));
  expect(called).toBe(false);

  const allowed = await handle(router, "/api/small", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: '{"a":1}',
  });
  expect(allowed.status).toBe(200);
  expect(await json(allowed)).toEqual({ a: 1 });
  expect(called).toBe(true);
});

test("jsonOnly routers refuse non-JSON POST bodies but not PATCH bodies", async () => {
  const router = new Router({ jsonOnly: true });
  router.post("/api/write", () => ({ saved: true }));
  router.patch("/api/write", (c) => c.body);

  const rejected = await handle(router, "/api/write", {
    method: "POST",
    headers: { "content-type": "text/plain" },
  });
  expect(rejected.status).toBe(415);
  expect((await json(rejected)).error).toBe(tr("en", "errors.sendJson"));

  const patched = await handle(router, "/api/write", {
    method: "PATCH",
    headers: { "content-type": "text/plain" },
    body: "ignored",
  });
  expect(patched.status).toBe(200);
  expect(await json(patched)).toEqual({});
});

test("decodes params and turns a malformed escape into a 400", async () => {
  const router = new Router();
  router.get("/api/things/:name", (c) => ({ name: c.params[0] }));

  expect(await json(await handle(router, "/api/things/a%20b"))).toEqual({ name: "a b" });

  const malformed = await handle(router, "/api/things/%E0%A4%A");
  expect(malformed.status).toBe(400);
  expect((await json(malformed)).error).toBe(tr("en", "errors.invalidText"));
});

test("returns localized JSON errors with retry hints", async () => {
  const router = new Router();
  router.get("/missing", () => missing("notFound"));
  router.get("/bad", () => bad("invalidBoolean"));
  router.get("/fail", () => fail(429, "goingTooFast"));
  router.get("/retry", () => {
    throw new HttpError(429, "goingABitFast", 12);
  });
  router.get("/params", () => {
    throw new HttpError(409, "artistNameClash", 0, { name: "Radiohead", id: 9 });
  });

  expect((await handle(router, "/missing")).status).toBe(404);
  expect((await handle(router, "/bad")).status).toBe(400);

  const retry = await handle(router, "/retry");
  expect(retry.status).toBe(429);
  expect(retry.headers.get("retry-after")).toBe("12");
  expect((await json(retry)).error).toBe(tr("en", "errors.goingABitFast"));

  const params = await handle(router, "/params");
  expect((await json(params)).error).toBe(tr("en", "errors.artistNameClash", { name: "Radiohead", id: 9 }));

  const spanish = await handle(router, "/missing", { headers: { "x-locale": "es" } });
  expect((await json(spanish)).error).toBe(tr("es", "errors.notFound"));
});

test("HttpError carries its status, key, retry and localized message", () => {
  const error = new HttpError(429, "goingABitFast", 15, { count: 2 });
  expect(error).toBeInstanceOf(Error);
  expect(error.status).toBe(429);
  expect(error.key).toBe("goingABitFast");
  expect(error.retryAfter).toBe(15);
  expect(error.params).toEqual({ count: 2 });
  expect(error.message).toBe(tr("en", "errors.goingABitFast", { count: 2 }));
});

test("unknown failures become a localized 500 and are logged", async () => {
  const router = new Router();
  const failure = new Error("boom");
  router.get("/boom", () => {
    throw failure;
  });

  const errors: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void errors.push(args);
  try {
    const response = await handle(router, "/boom");
    expect(response.status).toBe(500);
    expect((await json(response)).error).toBe(tr("en", "errors.somethingWentWrong"));
    expect(errors).toEqual([[failure]]);
  } finally {
    console.error = original;
  }
});

test("maps Postgres input errors to 400 responses", async () => {
  const router = new Router();
  const coded = (code: string) => () => {
    throw { cause: { code } };
  };
  router.get("/text", coded("22P02"));
  router.get("/number", coded("22003"));
  router.get("/encoding", coded("22021"));
  router.get("/uri", () => {
    throw new URIError("bad escape");
  });
  router.get("/other", coded("42P01"));

  expect((await json(await handle(router, "/text"))).error).toBe(tr("en", "errors.invalidNumber"));
  expect((await json(await handle(router, "/number"))).error).toBe(tr("en", "errors.invalidNumber"));
  expect((await json(await handle(router, "/encoding"))).error).toBe(tr("en", "errors.invalidText"));
  expect((await json(await handle(router, "/uri"))).error).toBe(tr("en", "errors.invalidText"));
  const original = console.error;
  console.error = () => {};
  try {
    expect((await handle(router, "/other")).status).toBe(500);
  } finally {
    console.error = original;
  }
});

test("crossSite compares origins against the request host and trusted list", () => {
  const target = url("/api/things");
  expect(crossSite(new Request(target), target)).toBe(false);
  expect(crossSite(new Request(target, { headers: { origin: "https://sonosphere.test" } }), target)).toBe(false);
  expect(crossSite(new Request(target, { headers: { origin: "https://elsewhere.test" } }), target)).toBe(true);
  expect(crossSite(new Request(target, { headers: { origin: "https://trusted.example" } }), target)).toBe(false);
  expect(crossSite(new Request(target, { headers: { origin: "https://other.example" } }), target)).toBe(false);
  expect(crossSite(new Request(target, { headers: { origin: "not a host" } }), target)).toBe(true);
  expect(crossSite(new Request(target, { headers: { origin: "http://[" } }), target)).toBe(true);
});

test("refuses cross-site writes before resolving the viewer", async () => {
  const router = new Router();
  router.post("/api/write", () => ({ saved: true }));

  const refused = await handle(router, "/api/write", {
    method: "POST",
    headers: { origin: "https://elsewhere.test", "content-type": "application/json" },
    body: "{}",
  });
  expect(refused.status).toBe(403);
  expect((await json(refused)).error).toBe(tr("en", "errors.crossSiteRefused"));
  expect(state.audits).toEqual([]);

  const trusted = await handle(router, "/api/write", {
    method: "POST",
    headers: { origin: "https://trusted.example", "content-type": "application/json" },
    body: "{}",
  });
  expect(trusted.status).toBe(200);

  const read = await handle(router, "/api/write", { headers: { origin: "https://elsewhere.test" } });
  expect(read.status).toBe(404);
});

test("audits state-changing impersonated requests", async () => {
  const actor = { ...member, id: 8, username: "admin" } as Viewer;
  state.user = member;
  state.actor = actor;

  const router = new Router();
  router.post("/api/things", () => ({ ok: true }));
  router.get("/api/things", () => ({ ok: true }));
  router.post("/api/me/stop-impersonating", () => ({ ok: true }));

  await handle(router, "/api/things?secret=1", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: "nope" }),
  });
  expect(state.audits).toHaveLength(1);
  expect(state.audits[0]!.actor).toBe(actor);
  expect(state.audits[0]!.entry).toEqual({
    action: "user.impersonate.request",
    targetType: "user",
    targetId: 7,
    label: "member",
    subjectId: 7,
    note: "POST /api/things",
  });

  state.audits = [];
  await handle(router, "/api/things");
  await handle(router, "/api/me/stop-impersonating", { method: "POST" });
  expect(state.audits).toEqual([]);
});

test("measures the request budget by viewer, address and write kind", async () => {
  const router = new Router({ prefix: "/api" });
  router.get("/read", () => ({ ok: true }));
  router.post("/write", () => ({ ok: true }));
  router.get("/image/x", () => ({ ok: true }));
  router.post("/import/upload", () => ({ ok: true }));

  const forwarded = { "x-forwarded-for": "1.2.3.4, 10.0.0.1" };
  await handle(router, "/api/read", { headers: forwarded });
  expect(state.hitWindowsCalls[0]).toEqual([
    [
      ["api-r:u7", 300, 60],
      ["api-r:u7", 6000, 3600],
      ["api-r:u7", 40_000, 86_400],
      ["api-ip:1.2.3.4", 600, 60],
      ["api-ip:1.2.3.4", 12_000, 3600],
    ],
  ]);

  state.hitWindowsCalls = [];
  state.user = null;
  state.actor = null;
  await handle(router, "/api/read", { headers: forwarded });
  expect(state.hitWindowsCalls[0]![0]).toContainEqual(["api-r:ip1.2.3.4", 120, 60]);

  state.hitWindowsCalls = [];
  state.user = member;
  state.actor = member;
  await handle(router, "/api/write", { method: "POST", headers: forwarded });
  expect(state.hitWindowsCalls[0]![0]).toEqual([
    ["api-w:u7", 60, 60],
    ["api-w:u7", 600, 3600],
    ["api-w:u7", 3000, 86_400],
    ["api-ip:1.2.3.4", 600, 60],
    ["api-ip:1.2.3.4", 12_000, 3600],
  ]);

  state.hitWindowsCalls = [];
  await handle(router, "/api/import/upload", { method: "POST", headers: forwarded });
  expect(state.hitWindowsCalls[0]![0]).toEqual([
    ["api-ip:1.2.3.4", 600, 60],
    ["api-ip:1.2.3.4", 12_000, 3600],
  ]);

  state.hitWindowsCalls = [];
  await handle(router, "/api/image/x", { headers: forwarded });
  await handle(router, "/api/read", { headers: forwarded });
  expect(state.hitWindowsCalls).toHaveLength(1);
  state.hitWindowsCalls = [];
  state.staff = true;
  await handle(router, "/api/read", { headers: forwarded });
  expect(state.hitWindowsCalls).toEqual([]);
});

test("returns 429 with Retry-After when the budget is exhausted", async () => {
  state.hitWindowsWait = 5;
  const router = new Router();
  router.get("/api/read", () => ({ ok: true }));

  const response = await handle(router, "/api/read");
  expect(response.status).toBe(429);
  expect(response.headers.get("retry-after")).toBe("5");
  expect((await json(response)).error).toBe(tr("en", "errors.goingTooFast"));
});

test("unknown image paths use the anonymous read budget without resolving the viewer", async () => {
  const router = new Router();
  router.get("/api/image/:id", () => ({ ok: true }));
  state.viewerError = new Error("unexpected viewer lookup");

  const response = await handle(router, "/api/image/a/extra", {
    headers: { cookie: "sid=abc; act_as=7", "x-forwarded-for": "1.2.3.4", "x-locale": "es" },
  });
  expect(response.status).toBe(404);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await json(response)).toEqual({ error: tr("es", "errors.notFound") });
  expect(state.hitWindowsCalls).toEqual([
    [
      [
        ["api-r:ip1.2.3.4", 120, 60],
        ["api-r:ip1.2.3.4", 2000, 3600],
        ["api-r:ip1.2.3.4", 10_000, 86_400],
        ["api-ip:1.2.3.4", 600, 60],
        ["api-ip:1.2.3.4", 12_000, 3600],
      ],
    ],
  ]);
});

test("unsupported methods keep origin checks and anonymous write limits without reading the body", async () => {
  const router = new Router({ jsonOnly: true });
  router.post("/api/import/upload", () => ({ ok: true }));
  state.viewerError = new Error("unexpected viewer lookup");

  const refused = await handle(router, "/api/import/upload", {
    method: "PUT",
    headers: { origin: "https://elsewhere.test" },
  });
  expect(refused.status).toBe(403);
  expect(state.hitWindowsCalls).toEqual([]);

  const req = new Request("https://sonosphere.test/api/import/upload", {
    method: "PUT",
    headers: { cookie: "sid=abc", "content-type": "application/json" },
    body: "{",
  });
  expect((await router.handle(req)).status).toBe(404);
  expect(req.bodyUsed).toBe(false);
  expect(state.hitWindowsCalls).toEqual([
    [
      [
        ["api-w:iplocal", 60, 60],
        ["api-w:iplocal", 600, 3600],
        ["api-w:iplocal", 3000, 86_400],
        ["api-ip:local", 600, 60],
        ["api-ip:local", 12_000, 3600],
      ],
    ],
  ]);

  state.hitWindowsWait = 5;
  const limited = await router.handle(req);
  expect(limited.status).toBe(429);
  expect(limited.headers.get("retry-after")).toBe("5");
  expect(await json(limited)).toEqual({ error: tr("en", "errors.goingTooFast") });
  expect(req.bodyUsed).toBe(false);
});

test("ipOf prefers the first forwarded address", () => {
  expect(ipOf(new Request("https://sonosphere.test", { headers: { "x-forwarded-for": "1.2.3.4, 5.6.7.8" } }))).toBe(
    "1.2.3.4"
  );
  expect(ipOf(new Request("https://sonosphere.test", { headers: { "x-forwarded-for": "  " } }))).toBe("local");
  expect(ipOf(new Request("https://sonosphere.test"))).toBe("local");
});

test("sets anonymous edge caching and answers conditional requests", async () => {
  const original = process.env.CLOUDFLARE_CACHE_PUBLIC;
  process.env.CLOUDFLARE_CACHE_PUBLIC = "1";
  try {
    const router = new Router();
    router.get("/api/charts", () => ({ charts: [] }), { edgeMaxAge: 60 });

    state.user = null;
    state.actor = null;
    const first = await handle(router, "/api/charts");
    expect(first.status).toBe(200);
    expect(first.headers.get("vary")).toBe("Cookie, Authorization");
    expect(first.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=60");
    const etag = first.headers.get("etag");
    expect(etag).toStartWith('W/"');

    const second = await handle(router, "/api/charts", { headers: { "if-none-match": etag! } });
    expect(second.status).toBe(304);
    expect(await second.text()).toBe("");

    state.user = member;
    state.actor = member;
    const privateResponse = await handle(router, "/api/charts");
    expect(privateResponse.headers.get("etag")).toBeNull();
    expect(privateResponse.headers.get("cloudflare-cdn-cache-control")).toBeNull();
    expect(privateResponse.headers.get("vary")).toBe("Cookie, Authorization");
  } finally {
    if (original === undefined) delete process.env.CLOUDFLARE_CACHE_PUBLIC;
    else process.env.CLOUDFLARE_CACHE_PUBLIC = original;
  }
});

test("answers anonymous conditional requests without invoking the handler or serialising again", async () => {
  const router = new Router();
  let serialisations = 0;
  let calls = 0;
  const payload = {
    toJSON: () => {
      serialisations++;
      return { charts: [] };
    },
  };
  router.get(
    "/api/expensive",
    () => {
      calls++;
      return payload;
    },
    { edgeMaxAge: 60 }
  );
  state.user = null;
  state.actor = null;

  const first = await handle(router, "/api/expensive");
  expect(first.status).toBe(200);
  expect(first.headers.get("cache-control")).toBe("private, no-cache");
  expect(serialisations).toBe(1);
  expect(calls).toBe(1);
  const etag = first.headers.get("etag")!;

  const revalidated = await handle(router, "/api/expensive", { headers: { "if-none-match": etag } });
  expect(revalidated.status).toBe(304);
  expect(revalidated.headers.get("etag")).toBe(etag);
  expect(await revalidated.text()).toBe("");
  expect(serialisations).toBe(1);

  const stale = await handle(router, "/api/expensive", { headers: { "if-none-match": '"other"' } });
  expect(stale.status).toBe(200);
  expect(serialisations).toBe(2);
  expect(calls).toBe(2);
});

test("still sets an ETag when Cloudflare caching is off", async () => {
  const original = process.env.CLOUDFLARE_CACHE_PUBLIC;
  delete process.env.CLOUDFLARE_CACHE_PUBLIC;
  try {
    const router = new Router();
    router.get("/api/charts", () => ({ charts: [] }), { edgeMaxAge: 60 });
    state.user = null;
    state.actor = null;

    const response = await handle(router, "/api/charts");
    expect(response.headers.get("etag")).toStartWith('W/"');
    expect(response.headers.get("cloudflare-cdn-cache-control")).toBeNull();
  } finally {
    if (original !== undefined) process.env.CLOUDFLARE_CACHE_PUBLIC = original;
  }
});

test("limit checks a sliding window and maps rejection to HttpError", async () => {
  await limit("key", 3, 10);
  expect(state.attemptCalls).toEqual([["key", 3, 10_000]]);

  state.attemptResult = false;
  const error = await limit("other", 1, 60).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(HttpError);
  expect((error as InstanceType<typeof HttpError>).status).toBe(429);
  expect((error as InstanceType<typeof HttpError>).key).toBe("tooManyAttempts");
  expect((error as InstanceType<typeof HttpError>).retryAfter).toBe(0);

  const custom = await limit("third", 1, 60, "goingTooFast").catch((e: unknown) => e);
  expect((custom as InstanceType<typeof HttpError>).key).toBe("goingTooFast");
});

test("throttle checks a fixed window and reports the wait", async () => {
  await throttle("key", 2, 30);
  expect(state.hitsCalls).toEqual([["key", 2, 30]]);

  state.hitsWait = 7;
  const error = await throttle("key", 2, 30).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(HttpError);
  expect((error as InstanceType<typeof HttpError>).status).toBe(429);
  expect((error as InstanceType<typeof HttpError>).key).toBe("goingABitFast");
  expect((error as InstanceType<typeof HttpError>).retryAfter).toBe(7);

  const custom = await throttle("key", 2, 30, "goingTooFast").catch((e: unknown) => e);
  expect((custom as InstanceType<typeof HttpError>).key).toBe("goingTooFast");
});

test("limitWindows reports the first rejected window", async () => {
  const windows = [
    { key: "a", kind: "fixed", max: 10, seconds: 60, message: "goingABitFast" },
    { key: "b", kind: "fixed", max: 10, seconds: 3600, message: "goingTooFast" },
  ] as const;

  state.rateWaits = [0, 0];
  await limitWindows(...windows);
  expect(state.rateCalls[0]).toEqual([windows]);

  state.rateWaits = [0, 12];
  const error = await limitWindows(...windows).catch((e: unknown) => e);
  expect((error as InstanceType<typeof HttpError>).status).toBe(429);
  expect((error as InstanceType<typeof HttpError>).key).toBe("goingTooFast");
  expect((error as InstanceType<typeof HttpError>).retryAfter).toBe(12);

  state.rateWaits = [0, -1];
  const negative = await limitWindows(...windows).catch((e: unknown) => e);
  expect((negative as InstanceType<typeof HttpError>).retryAfter).toBe(0);

  state.rateWaits = [9, 0];
  const first = await limitWindows(...windows).catch((e: unknown) => e);
  expect((first as InstanceType<typeof HttpError>).key).toBe("goingABitFast");
  expect((first as InstanceType<typeof HttpError>).retryAfter).toBe(9);
});

test("paging clamps limits, pages and offsets", () => {
  expect(paging(new URLSearchParams())).toEqual({ limit: 50, page: 1, offset: 0 });
  expect(paging(new URLSearchParams("limit=10&page=3"))).toEqual({ limit: 10, page: 3, offset: 20 });
  expect(paging(new URLSearchParams("limit=999"))).toEqual({ limit: 200, page: 1, offset: 0 });
  expect(paging(new URLSearchParams("limit=0"))).toEqual({ limit: 50, page: 1, offset: 0 });
  expect(paging(new URLSearchParams("limit=-1"))).toEqual({ limit: 1, page: 1, offset: 0 });
  expect(paging(new URLSearchParams("limit=2.9&page=2.9"))).toEqual({ limit: 2, page: 2, offset: 2 });
  expect(paging(new URLSearchParams("page=0"))).toEqual({ limit: 50, page: 1, offset: 0 });
  expect(paging(new URLSearchParams("limit=5&page=4"), 10, 20)).toEqual({ limit: 5, page: 4, offset: 15 });
});

test("int accepts integer numbers and strings only", () => {
  expect(int(0)).toBe(0);
  expect(int(42)).toBe(42);
  expect(int(-3)).toBe(-3);
  expect(int("42")).toBe(42);
  expect(int(" 42 ")).toBe(42);
  expect(int("1e3")).toBe(1000);
  expect(int("1.5")).toBeNull();
  expect(int(1.5)).toBeNull();
  expect(int("")).toBeNull();
  expect(int("   ")).toBeNull();
  expect(int("abc")).toBeNull();
  expect(int(NaN)).toBeNull();
  expect(int(Infinity)).toBeNull();
  expect(int(null)).toBeNull();
  expect(int(true)).toBeNull();
  expect(int({})).toBeNull();
});

test("bool keeps the current value unless a real boolean is given", () => {
  expect(bool(undefined, true)).toBe(true);
  expect(bool(undefined, false)).toBe(false);
  expect(bool(true, false)).toBe(true);
  expect(bool(false, true)).toBe(false);

  for (const value of ["true", 1, null, {}]) {
    expect(() => bool(value, true)).toThrow(tr("en", "errors.invalidBoolean"));
  }
});

test("oneOf returns an allowed string or null", () => {
  expect(oneOf("album", ["artist", "album", "track"])).toBe("album");
  expect(oneOf("tag", ["artist", "album", "track"])).toBeNull();
  expect(oneOf(1, ["artist"])).toBeNull();
  expect(oneOf(null, ["artist"])).toBeNull();
});

test("readCapped reads the body up to the byte budget", async () => {
  const empty = await readCapped(new Request("https://sonosphere.test/api/upload", { method: "POST" }), 10);
  expect(empty).toEqual(new Uint8Array());

  const body = await readCapped(
    new Request("https://sonosphere.test/api/upload", { method: "POST", body: "hello" }),
    10
  );
  expect(new TextDecoder().decode(body!)).toBe("hello");

  const exact = await readCapped(
    new Request("https://sonosphere.test/api/upload", {
      method: "POST",
      headers: { "content-length": "5" },
      body: "hello",
    }),
    5
  );
  expect(new TextDecoder().decode(exact!)).toBe("hello");
});

test("readCapped refuses declared or streamed bodies over the budget", async () => {
  const declared = new Request("https://sonosphere.test/api/upload", {
    method: "POST",
    headers: { "content-length": "11" },
    body: "hello world",
  });
  expect(await readCapped(declared, 10)).toBeNull();

  const chunks = ["12345", "67890", "x"];
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });
  const streamed = new Request("https://sonosphere.test/api/upload", {
    method: "POST",
    body: stream,
  });
  expect(await readCapped(streamed, 10)).toBeNull();
});
