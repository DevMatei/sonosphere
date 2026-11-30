import { afterEach, expect, test } from "bun:test";
import { cacheAnonymousAtEdge, edgeCachePublic } from "./edge-cache";

const previous = process.env.CLOUDFLARE_CACHE_PUBLIC;

afterEach(() => {
  if (previous === undefined) delete process.env.CLOUDFLARE_CACHE_PUBLIC;
  else process.env.CLOUDFLARE_CACHE_PUBLIC = previous;
});

const get = (headers: HeadersInit = {}) => new Request("https://sonosphere.test/charts", { headers });

const decorated = (req: Request, seconds = 60) => {
  const headers = new Headers();
  cacheAnonymousAtEdge(req, headers, seconds);
  return headers;
};

test("edge caching is opt-in with CLOUDFLARE_CACHE_PUBLIC=1", () => {
  delete process.env.CLOUDFLARE_CACHE_PUBLIC;
  expect(edgeCachePublic()).toBe(false);
  process.env.CLOUDFLARE_CACHE_PUBLIC = "true";
  expect(edgeCachePublic()).toBe(false);
  process.env.CLOUDFLARE_CACHE_PUBLIC = "1";
  expect(edgeCachePublic()).toBe(true);
});

test("adds a public CDN TTL for anonymous GET requests", () => {
  process.env.CLOUDFLARE_CACHE_PUBLIC = "1";
  const headers = decorated(get(), 90);
  expect(headers.get("Cloudflare-CDN-Cache-Control")).toBe("public, max-age=90");
});

test("does nothing while the feature is disabled", () => {
  process.env.CLOUDFLARE_CACHE_PUBLIC = "0";
  expect(decorated(get()).get("Cloudflare-CDN-Cache-Control")).toBeNull();
});

test("skips non-GET requests", () => {
  process.env.CLOUDFLARE_CACHE_PUBLIC = "1";
  for (const method of ["POST", "PATCH", "DELETE", "HEAD", "OPTIONS"]) {
    const req = new Request("https://sonosphere.test/charts", { method });
    expect(decorated(req).get("Cloudflare-CDN-Cache-Control")).toBeNull();
  }
});

test("skips requests carrying credentials", () => {
  process.env.CLOUDFLARE_CACHE_PUBLIC = "1";
  expect(decorated(get({ Authorization: "Bearer token" })).get("Cloudflare-CDN-Cache-Control")).toBeNull();
  expect(decorated(get({ Cookie: "sid=abc" })).get("Cloudflare-CDN-Cache-Control")).toBeNull();
  expect(decorated(get({ Cookie: "theme=dark; sid=abc" })).get("Cloudflare-CDN-Cache-Control")).toBeNull();
  expect(decorated(get({ Cookie: "act_as=7" })).get("Cloudflare-CDN-Cache-Control")).toBeNull();
  expect(decorated(get({ Cookie: "theme=dark; act_as=7" })).get("Cloudflare-CDN-Cache-Control")).toBeNull();
});

test("ignores cookie names that merely contain the reserved prefixes", () => {
  process.env.CLOUDFLARE_CACHE_PUBLIC = "1";
  expect(decorated(get({ Cookie: "sidebar=x" })).get("Cloudflare-CDN-Cache-Control")).toBe("public, max-age=60");
  expect(decorated(get({ Cookie: "my_sid=x" })).get("Cloudflare-CDN-Cache-Control")).toBe("public, max-age=60");
});

test("skips responses that set cookies", () => {
  process.env.CLOUDFLARE_CACHE_PUBLIC = "1";
  const headers = new Headers({ "Set-Cookie": "sid=abc" });
  cacheAnonymousAtEdge(get(), headers, 60);
  expect(headers.get("Cloudflare-CDN-Cache-Control")).toBeNull();
});

test("accepts a zero TTL", () => {
  process.env.CLOUDFLARE_CACHE_PUBLIC = "1";
  expect(decorated(get(), 0).get("Cloudflare-CDN-Cache-Control")).toBe("public, max-age=0");
});
