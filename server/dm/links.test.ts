import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { digest } from "../util";

const state = {
  shared: false,
  groupShared: false,
  sharedCalls: [] as unknown[],
  groupCalls: [] as unknown[],
  kv: new Map<string, unknown>(),
  sets: [] as { key: string; value: unknown; ttl: number }[],
  limits: [] as string[],
  limitFails: false,
  lookups: [] as string[],
  fetches: [] as { url: string; headers: Headers }[],
  responses: [] as (Response | Error)[],
  converted: [] as Uint8Array[],
  small: new Uint8Array([1, 2, 3]),
  convertFails: false,
  capped: new Uint8Array([4, 5, 6]) as Uint8Array | null,
};

const url = "https://8.8.8.8/page";

mock.module("node:dns/promises", () => ({
  lookup: async (host: string) => {
    state.lookups.push(host);
    return [{ address: "8.8.8.8", family: 4 }];
  },
}));
mock.module("../http", () => ({
  limit: async (key: string) => {
    state.limits.push(key);
    if (state.limitFails) throw Object.assign(new Error("429:tooManyRequests"), { status: 429 });
  },
}));
mock.module("../kv", () => ({
  getJson: async (key: string) => state.kv.get(key) ?? null,
  setJson: async (key: string, value: unknown, ttl: number) => {
    state.kv.set(key, value);
    state.sets.push({ key, value, ttl });
  },
}));
mock.module("../images/process", () => ({
  convert: async (data: Uint8Array) => {
    state.converted.push(data);
    if (state.convertFails) throw new Error("not an image");
    return { width: 1, height: 1, large: data, small: state.small };
  },
}));
mock.module("../images/remote", () => ({
  readCapped: async () => state.capped,
}));
mock.module("./service", () => ({
  sharesLink: async (me: { id: number }, thread: string | null, link: string) => {
    state.sharedCalls.push([me.id, thread, link]);
    return state.shared;
  },
}));
mock.module("./groups", () => ({
  sharesLink: async (me: { id: number }, group: string | null, link: string) => {
    state.groupCalls.push([me.id, group, link]);
    return state.groupShared;
  },
}));

const originalFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const address = input instanceof Request ? input.url : String(input);
  state.fetches.push({ url: address, headers: new Headers(init?.headers) });
  const next = state.responses.shift();
  if (!next) throw new Error(`Unexpected fetch: ${address}`);
  if (next instanceof Error) throw next;
  return next;
}) as typeof fetch;

const { linkFor, linkPicture } = await import("./links");

const html = (body: string, type = "text/html; charset=utf-8") =>
  new Response(body, { headers: { "content-type": type } });

const me = { id: 7, username: "me" } as never;

beforeEach(() => {
  state.shared = false;
  state.groupShared = false;
  state.sharedCalls = [];
  state.groupCalls = [];
  state.kv.clear();
  state.sets = [];
  state.limits = [];
  state.limitFails = false;
  state.lookups = [];
  state.fetches = [];
  state.responses = [];
  state.converted = [];
  state.small = new Uint8Array([1, 2, 3]);
  state.convertFails = false;
  state.capped = new Uint8Array([4, 5, 6]);
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

test("a link nobody shared gets no preview and no fetch", async () => {
  expect(await linkFor(me, new URLSearchParams({ url, thread: "3" }))).toEqual({ preview: null });

  expect(state.sharedCalls).toEqual([[7, "3", url]]);
  expect(state.fetches).toEqual([]);
});

test("a shared link is scraped into a cached preview", async () => {
  state.shared = true;
  state.responses.push(
    html(
      `<html><head>
        <meta property="og:title" content="Rock &amp; Roll">
        <meta property="og:description" content="  A   loud   show  ">
        <meta property="og:site_name" content="Example">
        <meta property="og:image" content="/cover.png">
      </head></html>`
    )
  );

  const result = await linkFor(me, new URLSearchParams({ url, thread: "3" }));

  const image = digest("https://8.8.8.8/cover.png").slice(0, 32);
  expect(result).toEqual({
    preview: {
      url,
      title: "Rock & Roll",
      description: "A loud show",
      site: "Example",
      image,
    },
  });
  expect(state.fetches[0]!.url).toBe(url);
  expect(state.fetches[0]!.headers.get("accept")).toBe("text/html,application/xhtml+xml");
  expect(state.kv.get(`dmlink-pic:${image}`)).toEqual({ url: "https://8.8.8.8/cover.png" });
  expect(state.kv.get(`dmlink:${digest(url)}`)).toEqual({ p: result.preview });
  expect(state.sets.find((s) => s.key === `dmlink:${digest(url)}`)!.ttl).toBe(24 * 3600_000);
  expect(state.limits).toEqual(["dmlink:7"]);
});

test("the page title is used when no social title exists, with the host as the site", async () => {
  state.shared = true;
  state.responses.push(
    html("<html><head><title>  Page   title </title></head><body><title>Second</title></body></html>")
  );

  const result = await linkFor(me, new URLSearchParams({ url: "https://8.8.8.8/no-og", thread: "3" }));

  expect(result.preview).toMatchObject({ title: "Page title", description: null, site: "8.8.8.8", image: null });
});

test("entities and whitespace are decoded and tidied, with length caps", async () => {
  state.shared = true;
  state.responses.push(
    html(
      `<html><head>
        <meta property="og:title" content="  A&#x1F600; &lt;title&gt;  ">
        <meta property="og:description" content="${"x".repeat(400)}">
        <meta property="og:site_name" content="${"s".repeat(100)}">
      </head></html>`
    )
  );

  const result = await linkFor(me, new URLSearchParams({ url, thread: "3" }));

  expect(result.preview!.title).toBe("A😀 <title>");
  expect(result.preview!.description).toHaveLength(300);
  expect(result.preview!.site).toHaveLength(80);
});

test("the first meta tag wins and twitter tags are the fallback", async () => {
  state.shared = true;
  state.responses.push(
    html(
      `<html><head>
        <meta property="og:title" content="First">
        <meta property="og:title" content="Second">
        <meta name="twitter:description" content="Tweet">
        <meta name="twitter:image:src" content="https://1.1.1.1/t.png">
      </head></html>`
    )
  );

  const result = await linkFor(me, new URLSearchParams({ url, thread: "3" }));

  expect(result.preview).toMatchObject({
    title: "First",
    description: "Tweet",
    site: "8.8.8.8",
    image: digest("https://1.1.1.1/t.png").slice(0, 32),
  });
});

test("a relative image resolves against the final URL after redirects", async () => {
  state.shared = true;
  state.responses.push(new Response(null, { status: 302, headers: { location: "/next" } }));
  state.responses.push(
    html(
      '<html><head><meta property="og:title" content="Next"><meta property="og:image" content="pic.png"></head></html>'
    )
  );

  const result = await linkFor(me, new URLSearchParams({ url, thread: "3" }));

  expect(result.preview!.image).toBe(digest("https://8.8.8.8/pic.png").slice(0, 32));
  expect(state.fetches.map((f) => f.url)).toEqual([url, "https://8.8.8.8/next"]);
});

test("redirects on the same host share a DNS check and use the checked address", async () => {
  state.shared = true;
  state.responses.push(
    new Response(null, { status: 302, headers: { location: "/next" } }),
    html("<title>Next</title>")
  );
  const url = "https://news.example/page";

  expect(await linkFor(me, new URLSearchParams({ url, thread: "3" }))).toMatchObject({
    preview: { url, title: "Next", site: "news.example" },
  });
  expect(state.lookups).toEqual(["news.example"]);
  expect(state.fetches.map(({ url, headers }) => [url, headers.get("host")])).toEqual([
    ["https://8.8.8.8/page", "news.example"],
    ["https://8.8.8.8/next", "news.example"],
  ]);
});

test("a non-HTML answer or a page without a title has no preview", async () => {
  state.shared = true;
  state.responses.push(html("{}", "application/json"));

  expect(await linkFor(me, new URLSearchParams({ url, thread: "3" }))).toEqual({ preview: null });

  state.shared = true;
  state.responses.push(html("<html><head></head></html>"));
  expect(await linkFor(me, new URLSearchParams({ url: "https://8.8.8.8/empty", thread: "3" }))).toEqual({
    preview: null,
  });
  expect(state.kv.get(`dmlink:${digest("https://8.8.8.8/empty")}`)).toEqual({ p: null });
});

test("a failed or timed-out fetch is cached as no preview", async () => {
  state.shared = true;
  state.responses.push(new TypeError("fetch failed"));

  expect(await linkFor(me, new URLSearchParams({ url, thread: "3" }))).toEqual({ preview: null });
  expect((state.kv.get(`dmlink:${digest(url)}`) as { p: unknown }).p).toBeNull();
});

test("private, malformed, credentialed and non-standard-port addresses are refused", async () => {
  const refused = [
    "http://127.0.0.1/page",
    "http://10.0.0.1/page",
    "http://192.168.1.1/page",
    "http://172.16.0.1/page",
    "http://169.254.1.1/page",
    "http://100.64.0.1/page",
    "http://198.18.0.1/page",
    "http://0.0.0.0/page",
    "http://224.0.0.1/page",
    "http://[::1]/page",
    "http://[::ffff:127.0.0.1]/page",
    "http://[2001:db8::1]/page",
    "http://[2002::1]/page",
    "ftp://8.8.8.8/page",
    "https://user:pass@8.8.8.8/page",
    "https://8.8.8.8:8443/page",
    "http://localhost/page",
  ];

  for (const address of refused) {
    state.shared = true;
    expect(await linkFor(me, new URLSearchParams({ url: address, thread: "3" }))).toEqual({ preview: null });
  }

  expect(state.fetches).toEqual([]);
});

test("public IPv6 addresses are accepted", async () => {
  state.shared = true;
  state.responses.push(html('<html><head><meta property="og:title" content="V6"></head></html>'));

  const result = await linkFor(me, new URLSearchParams({ url: "https://[2606:4700:4700::1111]/page", thread: "3" }));

  expect(result.preview).toMatchObject({ title: "V6" });
  expect(state.fetches).toHaveLength(1);
});

test("redirects are checked on every hop", async () => {
  state.shared = true;
  state.responses.push(new Response(null, { status: 301, headers: { location: "http://127.0.0.1/" } }));

  expect(await linkFor(me, new URLSearchParams({ url, thread: "3" }))).toEqual({ preview: null });
  expect(state.fetches).toHaveLength(1);
});

test("more than four redirects gives up", async () => {
  state.shared = true;
  for (let i = 0; i < 6; i++)
    state.responses.push(new Response(null, { status: 302, headers: { location: `/hop-${i}` } }));

  expect(await linkFor(me, new URLSearchParams({ url, thread: "3" }))).toEqual({ preview: null });
  expect(state.fetches).toHaveLength(5);
});

test("a URL over 2048 characters is not even shared-checked", async () => {
  const long = `https://8.8.8.8/${"a".repeat(2048)}`;

  expect(await linkFor(me, new URLSearchParams({ url: long, thread: "3" }))).toEqual({ preview: null });
  expect(state.sharedCalls).toEqual([]);
});

test("a group link uses the group's sharing check", async () => {
  state.groupShared = true;
  state.responses.push(html('<html><head><meta property="og:title" content="Group"></head></html>'));

  const result = await linkFor(me, new URLSearchParams({ url, group: "5" }));

  expect(state.groupCalls).toEqual([[7, "5", url]]);
  expect(state.sharedCalls).toEqual([]);
  expect(result.preview).toMatchObject({ title: "Group" });
});

test("a cached preview is returned without fetching or counting again", async () => {
  state.shared = true;
  const cached = { url, title: "Cached", description: null, site: null, image: null };
  state.kv.set(`dmlink:${digest(url)}`, { p: cached });

  expect(await linkFor(me, new URLSearchParams({ url, thread: "3" }))).toEqual({ preview: cached });
  expect(state.fetches).toEqual([]);
  expect(state.limits).toEqual([]);
});

test("a cached miss is returned without fetching", async () => {
  state.shared = true;
  state.kv.set(`dmlink:${digest(url)}`, { p: null });

  expect(await linkFor(me, new URLSearchParams({ url, thread: "3" }))).toEqual({ preview: null });
  expect(state.fetches).toEqual([]);
});

test("the preview allowance is enforced", async () => {
  state.shared = true;
  state.limitFails = true;

  await expect(linkFor(me, new URLSearchParams({ url, thread: "3" }))).rejects.toMatchObject({ status: 429 });
  expect(state.fetches).toEqual([]);
});

test("linkPicture serves a cached thumbnail without fetching", async () => {
  const id = "a".repeat(32);
  state.kv.set(`dmlink-thumb:${id}`, { b: Buffer.from([9, 8, 7]).toString("base64") });

  expect(await linkPicture(id)).toEqual(new Uint8Array([9, 8, 7]));
  expect(state.fetches).toEqual([]);
});

test("linkPicture returns nothing when the source is unknown or private", async () => {
  expect(await linkPicture("b".repeat(32))).toBeNull();

  const id = "c".repeat(32);
  state.kv.set(`dmlink-pic:${id}`, { url: "http://127.0.0.1/pic.png" });
  expect(await linkPicture(id)).toBeNull();
  expect(state.fetches).toEqual([]);
});

test("linkPicture re-encodes a fetched picture and caches the thumbnail", async () => {
  const id = "d".repeat(32);
  state.kv.set(`dmlink-pic:${id}`, { url: "https://1.1.1.1/pic.png" });
  state.responses.push(new Response(new Uint8Array([1, 2]), { headers: { "content-type": "image/png" } }));

  expect(await linkPicture(id)).toEqual(state.small);

  expect(state.fetches[0]!.url).toBe("https://1.1.1.1/pic.png");
  expect(state.fetches[0]!.headers.get("accept")).toBe("image/*");
  expect(state.converted).toEqual([new Uint8Array([4, 5, 6])]);
  expect(state.kv.get(`dmlink-thumb:${id}`)).toEqual({ b: Buffer.from(state.small).toString("base64") });
  expect(state.sets.find((s) => s.key === `dmlink-thumb:${id}`)!.ttl).toBe(7 * 24 * 3600_000);
});

test("linkPicture returns nothing when the fetch, size cap or processing fails", async () => {
  const id = "e".repeat(32);
  state.kv.set(`dmlink-pic:${id}`, { url: "https://1.1.1.1/pic.png" });

  state.responses.push(new TypeError("offline"));
  expect(await linkPicture(id)).toBeNull();

  state.kv.set(`dmlink-pic:${id}`, { url: "https://1.1.1.1/pic.png" });
  state.responses.push(new Response(new Uint8Array([1]), { headers: { "content-type": "image/png" } }));
  state.capped = null;
  expect(await linkPicture(id)).toBeNull();

  state.kv.set(`dmlink-pic:${id}`, { url: "https://1.1.1.1/pic.png" });
  state.responses.push(new Response(new Uint8Array([1]), { headers: { "content-type": "image/png" } }));
  state.capped = new Uint8Array([1]);
  state.convertFails = true;
  expect(await linkPicture(id)).toBeNull();
  expect(state.kv.has(`dmlink-thumb:${id}`)).toBe(false);
});
