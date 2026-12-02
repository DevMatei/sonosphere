import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TITLES } from "../shared/titles";
import { IMPORT_WORKER_PATH } from "../shared/import-worker";
import { renderToString } from "react-dom/server";
import { createElement } from "react";
import GuidelinesDocument from "../src/pages/guidelines-document";

type Viewer = {
  id: number;
  username: string;
  theme: string | null;
  locale: string;
  isAdmin: boolean;
  banned: boolean;
  role: string;
};

const state = {
  viewer: null as Viewer | null,
  actor: null as Viewer | null,
  viewerError: null as Error | null,
  seo: { title: "Page", description: "Description", index: true } as Record<string, unknown>,
  locale: "en" as string,
  foundUser: null as { username: string } | null,
  findError: null as Error | null,
  findCalls: [] as string[],
  seoUsers: [] as (unknown | null | undefined)[],
  edgeCalls: [] as { headers: Headers; seconds: number }[],
  docCalls: [] as string[],
  commonCalls: [] as string[],
};

const escapeHtml = (value: string) =>
  value.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

mock.module("./developer-docs", () => ({
  docMarkdown: async (_req: Request, path: string) => {
    state.docCalls.push(path);
    return new Response(`doc:${path}`, { status: 200, headers: { "content-type": "text/markdown" } });
  },
}));
mock.module("./auth/session", () => ({
  viewerOf: async () => {
    if (state.viewerError) throw state.viewerError;
    return { user: state.viewer, actor: state.actor };
  },
}));
mock.module("./auth/service", () => ({
  me: () => {
    throw new Error("The HTML shell must not load a full session");
  },
}));
mock.module("./seo", () => ({
  escape: escapeHtml,
  pageSeo: async (_url: URL, _signedIn: boolean, user?: unknown) => {
    state.seoUsers.push(user);
    return state.seo;
  },
  seoContent: (seo: { title: string }) => `<main>content:${escapeHtml(seo.title)}</main>`,
  seoHead: (seo: { title: string }, nonce: string) =>
    `<title>${escapeHtml(seo.title)}</title><meta name="nonce" content="${nonce}">`,
}));
mock.module("./i18n", () => ({
  commonText: async (locale: string, key: string) => {
    state.commonCalls.push(`${locale}:${key}`);
    return `[${locale}:${key}]`;
  },
  requestLocale: () => state.locale,
}));
mock.module("./sitemap", () => ({
  crawlerRoutes: {
    "/robots.txt": () => new Response("robots"),
    "/sitemap.xml": () => new Response("sitemap"),
  },
}));
mock.module("./users/repo", () => ({
  findByName: async (name: string) => {
    state.findCalls.push(name);
    if (state.findError) throw state.findError;
    return state.foundUser;
  },
}));
mock.module("./edge-cache", () => ({
  cacheAnonymousAtEdge: (_req: Request, headers: Headers, seconds: number) => {
    state.edgeCalls.push({ headers, seconds });
    headers.set("Cloudflare-CDN-Cache-Control", `public, max-age=${seconds}`);
  },
}));
mock.module("./site/roles", () => ({
  isStaff: (viewer: Viewer | null) => !!viewer && !viewer.banned && viewer.isAdmin,
}));
mock.module("../shared/log", () => ({
  logger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }),
}));

let root: string;
let originalCwd: string;
let routes: Awaited<ReturnType<typeof import("./app").appRoutes>>;
const { appRoutes } = await import(`./app.ts?test=${crypto.randomUUID()}`);

const shell = (body = "") => `<!doctype html>
<html lang="en">
<head><title>Old title</title><script src="/assets/app.js"></script></head>
<body><div id="root">${body}</div></body>
</html>`;

beforeAll(async () => {
  originalCwd = process.cwd();
  root = mkdtempSync(join(tmpdir(), "sonosphere-app-"));
  const dist = join(root, "dist");
  mkdirSync(join(dist, "assets"), { recursive: true });
  mkdirSync(join(dist, "icons", "brand"), { recursive: true });
  writeFileSync(join(dist, "index.html"), shell("<!--app-shell--><!--/app-shell-->"));
  writeFileSync(join(dist, "home.html"), shell("__SHELL_HOME__"));
  writeFileSync(join(dist, "guidelines.html"), renderToString(createElement(GuidelinesDocument)));
  writeFileSync(join(dist, "staff.json"), JSON.stringify({ scripts: ["assets/staff.js"] }));
  writeFileSync(join(dist, "assets", "app.js"), "console.log('app')");
  writeFileSync(join(dist, "assets", "staff.js"), "console.log('staff')");
  writeFileSync(join(dist, "assets", "import-worker.js"), "self.onmessage = () => {};");
  writeFileSync(join(dist, "assets", "social-card.png"), "png");
  writeFileSync(join(dist, "icons", "brand", "favicon.ico"), "icon");
  writeFileSync(join(dist, "icons", "brand", "apple-touch-icon.png"), "icon");
  writeFileSync(join(dist, "icons", "favicon.ico"), "icon");
  writeFileSync(join(dist, "icons", "apple-touch-icon.png"), "icon");
  process.chdir(root);
  routes = await appRoutes();
});

afterAll(() => {
  process.chdir(originalCwd);
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  state.viewer = null;
  state.actor = null;
  state.viewerError = null;
  state.seo = { title: "Page", description: "Description", index: true };
  state.locale = "en";
  state.foundUser = null;
  state.findError = null;
  state.findCalls = [];
  state.seoUsers = [];
  state.edgeCalls = [];
  state.docCalls = [];
});

const get = (path: string, headers: Record<string, string> = {}) =>
  call("/*", new Request(`https://sonosphere.test${path}`, { headers }));

const asset = (path: string, headers: Record<string, string> = {}) =>
  call("/assets/*", new Request(`https://sonosphere.test${path}`, { headers }));

function call(route: string, req: Request) {
  const handler = (routes as unknown as Record<string, (r: Request) => Response | Promise<Response>>)[route]!;
  return handler(req);
}

const nonceOf = (html: string) => /nonce="([^"]+)"/.exec(html)?.[1] ?? null;

const viewer = (overrides: Partial<Viewer> = {}): Viewer => ({
  id: 7,
  username: "listener",
  theme: "dark",
  locale: "en",
  isAdmin: false,
  banned: false,
  role: "user",
  ...overrides,
});

test("merges crawler, icon, asset and shell routes", () => {
  expect(routes["/robots.txt"]).toBeFunction();
  expect(routes["/sitemap.xml"]).toBeFunction();
  const map = routes as unknown as Record<string, unknown>;
  expect(map["/favicon.ico"]).toBeFunction();
  expect(map["/apple-touch-icon.png"]).toBeFunction();
  expect(routes["/assets/*"]).toBeFunction();
  expect(routes["/*"]).toBeFunction();
});

test("guidelines serves an English SSR root without viewer data even for a signed-in request", async () => {
  state.viewer = viewer();
  state.viewerError = new Error("guidelines must not resolve the viewer");
  state.locale = "ar";
  const response = await get("/guidelines", { "Accept-Language": "ar" });
  const html = await response.text();
  expect(response.status).toBe(200);
  expect(html).toContain('<html lang="en">');
  expect(html).toContain('id="root" data-ssr="guidelines"');
  expect(html).toContain("Community Guidelines");
  expect(html).toContain("11. Changes");
  expect(html).toContain('window.__ME={"user":null}');
  expect(html).not.toContain('"username":"listener"');
  expect(html).not.toContain("content:Page");
  expect(response.headers.get("content-security-policy")).toContain(`'nonce-${nonceOf(html)}'`);
});

test("serves public assets with long-lived caching and revalidation", async () => {
  const response = await asset("/assets/app.js");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toStartWith("text/javascript");
  expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  const etag = response.headers.get("etag");
  expect(etag).toStartWith('W/"');
  expect(await response.text()).toBe("console.log('app')");

  const cached = await asset("/assets/app.js", { "if-none-match": etag! });
  expect(cached.status).toBe(304);
  expect(await cached.text()).toBe("");
});

test("gives the social card and import worker their own cache lifetimes", async () => {
  const card = await asset("/assets/social-card.png");
  expect(card.headers.get("cache-control")).toBe("public, max-age=86400");

  const worker = await asset(IMPORT_WORKER_PATH);
  expect(worker.headers.get("cache-control")).toBe("public, no-cache");
});

test("hides staff assets from anonymous and non-staff viewers", async () => {
  expect((await asset("/assets/staff.js")).status).toBe(404);

  state.viewer = viewer({ isAdmin: false });
  state.actor = state.viewer;
  expect((await asset("/assets/staff.js")).status).toBe(404);

  state.viewer = viewer({ isAdmin: true });
  state.actor = state.viewer;
  const response = await asset("/assets/staff.js");
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
  expect(response.headers.get("vary")).toBe("Cookie");
});

test("returns 404 for unknown assets and files that disappeared", async () => {
  expect((await asset("/assets/missing.js")).status).toBe(404);
});

test("serves icons from the built icon folder", async () => {
  const response = await call("/favicon.ico", new Request("https://sonosphere.test/favicon.ico"));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("public, max-age=604800");
  expect(await response.text()).toBe("icon");
});

test("passes crawler routes through unchanged", async () => {
  expect(await (await call("/robots.txt", new Request("https://sonosphere.test/robots.txt"))).text()).toBe("robots");
  expect(await (await call("/sitemap.xml", new Request("https://sonosphere.test/sitemap.xml"))).text()).toBe("sitemap");
});

test("renders the guest home with localized shell, SEO and a fresh nonce", async () => {
  const first = await get("/");
  expect(first.status).toBe(200);
  expect(first.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(first.headers.get("cache-control")).toBe("private, no-cache");
  expect(first.headers.get("vary")).toBe("Cookie, Authorization, Accept-Language, X-Locale");
  expect(first.headers.get("link")).toBe(
    "</api/home>; rel=preload; as=fetch; crossorigin=anonymous; fetchpriority=low, </api/site>; rel=preload; as=fetch; crossorigin=anonymous; fetchpriority=low"
  );

  const html = await first.text();
  expect(html).toContain('<html lang="en">');
  expect(html).toContain("<title>Page</title>");
  expect(html).toContain("[en:home]");
  expect(html).toContain('window.__ME={"user":null}');
  expect(html).not.toContain("__spin_guest_nonce__");
  const nonce = nonceOf(html);
  expect(nonce).toBeString();
  expect(first.headers.get("content-security-policy")).toContain(`'nonce-${nonce}'`);
  expect(html).toContain(`<script nonce="${nonce}" src="/assets/app.js"></script>`);

  const second = await get("/");
  expect(nonceOf(await second.text())).not.toBe(nonce);
});

test("caches the guest home per locale", async () => {
  state.locale = "es";
  const response = await get("/");
  const html = await response.text();
  expect(html).toContain('<html lang="es">');
  expect(html).toContain("[es:home]");
  expect(html).not.toContain("[en:home]");
});

test("sets right-to-left direction on Arabic and Hebrew guest homes", async () => {
  for (const locale of ["ar", "he"] as const) {
    state.locale = locale;
    expect(await (await get("/")).text()).toContain(`<html lang="${locale}" dir="rtl">`);
  }
});

test("preloads the full session and embeds only the effective viewer ID and locale", async () => {
  state.viewer = viewer({ locale: "fr" });
  state.actor = viewer({ id: 8, isAdmin: true });

  const response = await get("/");
  const html = await response.text();
  expect(response.status).toBe(200);
  expect(html).toContain('<html lang="en" data-scheme="dark">');
  expect(html).toContain(`<title>${TITLES.home}</title>`);
  expect(html).toContain('window.__ME={"user":{"id":7,"locale":"fr"}}');
  expect(html).not.toContain("listener");
  expect(html).toContain(`<script nonce="${nonceOf(html)}" src="/assets/app.js"></script>`);
  expect(response.headers.get("link")).toContain("</api/me>; rel=preload; as=fetch; crossorigin=anonymous");
  expect(response.headers.get("link")).toContain("</api/home>; rel=preload");
  expect(response.headers.get("cache-control")).toBe("private, no-cache");
});

test("omits unrecognized locales from the inline session", async () => {
  state.viewer = viewer({ locale: "</script><b>" });
  state.actor = state.viewer;

  const response = await get("/charts");
  const html = await response.text();
  expect(html).toContain('window.__ME={"user":{"id":7,"locale":""}}');
  expect(html).not.toContain("</script><b>");
  expect(response.headers.get("link")).toBe("</api/me>; rel=preload; as=fetch; crossorigin=anonymous");
});

test("omits the scheme attribute for the default theme", async () => {
  state.viewer = viewer({ theme: null });
  state.actor = state.viewer;
  expect(await (await get("/charts")).text()).toContain('<html lang="en">');
});

test("treats a failing session lookup as anonymous", async () => {
  state.viewerError = new Error("session store down");
  const response = await get("/charts");
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('window.__ME={"user":null}');
});

test("serves the app shell for docs and negotiates Markdown", async () => {
  for (const path of ["/developers", "/help"]) {
    const html = await get(path, { accept: "text/html" });
    expect(html.status).toBe(200);
    expect(html.headers.get("content-type")).toContain("text/html");
    expect(html.headers.get("vary")).toContain(", Accept");
    expect(await html.text()).toContain("window.__ME");
    const markdown = await get(path, { accept: "text/markdown" });
    expect(await markdown.text()).toBe(`doc:${path}`);
  }
  expect(state.docCalls).toEqual(["/developers", "/help"]);
});

test("redirects a renamed user and preserves the rest of the URL", async () => {
  state.foundUser = { username: "Foo" };
  const response = await get("/user/foo/journal?page=2");
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("/user/Foo/journal?page=2");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.text()).toBe("");
  expect(state.findCalls).toEqual(["foo"]);
});

test("does not redirect when the name already matches", async () => {
  state.foundUser = { username: "Foo" };
  const response = await get("/user/Foo");
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('window.__ME={"user":null}');
  expect(state.seoUsers).toEqual([state.foundUser]);
});

test("survives an unknown user or malformed percent-encoding", async () => {
  state.foundUser = null;
  expect((await get("/user/ghost")).status).toBe(200);

  state.findCalls = [];
  expect((await get("/user/%E0%A4%A")).status).toBe(200);
  expect(state.findCalls).toEqual([]);
});

test("honours SEO status codes", async () => {
  state.seo = { title: "Not found", description: "Missing", status: 404, index: false };
  const response = await get("/missing-page");
  expect(response.status).toBe(404);
  expect(await response.text()).toContain("<title>Not found</title>");
});

test("adds anonymous edge caching to an artist page", async () => {
  state.seo = {
    title: "Radiohead",
    description: "Artist",
    index: true,
    schema: { "@type": "MusicGroup", name: "Radiohead" },
  };

  const response = await get("/music/Radiohead");
  expect(response.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=60");
  expect(state.edgeCalls).toHaveLength(1);
  expect(state.edgeCalls[0]!.seconds).toBe(60);
  expect(state.edgeCalls[0]!.headers).toBeInstanceOf(Headers);
});

test("skips edge caching for signed-in viewers, non-artists and query strings", async () => {
  state.seo = {
    title: "Radiohead",
    description: "Artist",
    index: true,
    schema: { "@type": "MusicGroup", name: "Radiohead" },
  };

  await get("/music/Radiohead?from=home");
  expect(state.edgeCalls).toEqual([]);

  await get("/music/Radiohead");
  expect(state.edgeCalls).toHaveLength(1);

  state.seo = { title: "Charts", description: "Charts", index: true };
  await get("/charts");
  expect(state.edgeCalls).toHaveLength(1);

  state.seo = {
    title: "Radiohead",
    description: "Artist",
    index: true,
    schema: { "@type": "MusicGroup", name: "Radiohead" },
  };
  state.viewer = viewer();
  state.actor = state.viewer;
  await get("/music/Radiohead");
  expect(state.edgeCalls).toHaveLength(1);
});

test("never caches the guest home at the edge", async () => {
  state.seo = {
    title: "Radiohead",
    description: "Artist",
    index: true,
    schema: { "@type": "MusicGroup", name: "Radiohead" },
  };
  const response = await get("/");
  expect(response.headers.get("cloudflare-cdn-cache-control")).toBeNull();
  expect(state.edgeCalls).toEqual([]);
});
