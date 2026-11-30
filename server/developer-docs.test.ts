import { afterAll, expect, mock, test } from "bun:test";
import esDev from "../shared/i18n/es/dev";
import enDev from "../shared/i18n/en/dev";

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

const previousSiteUrl = process.env.SITE_URL;
process.env.SITE_URL = "https://sonosphere.test";
const { docMarkdown, docResponse, docsRoutes, llmsTxt } = await import(
  `./developer-docs.ts?test=${crypto.randomUUID()}`
);

afterAll(() => {
  if (previousSiteUrl === undefined) delete process.env.SITE_URL;
  else process.env.SITE_URL = previousSiteUrl;
});

const request = (path: string, headers: Record<string, string> = {}) =>
  new Request(`https://sonosphere.test${path}`, { headers });
const english = (key: keyof typeof enDev) => enDev[key];

test("publishes every documentation route", () => {
  expect(Object.keys(docsRoutes)).toEqual([
    "/help",
    "/developers",
    "/llms.txt",
    "/llms-full.txt",
    "/developers.md",
    "/help.md",
  ]);
});

test("renders the developer page with navigation, methods and security headers", async () => {
  const response = await docsRoutes["/developers"](request("/developers"));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
  expect(response.headers.get("content-language")).toBe("en");
  expect(response.headers.get("vary")).toBe("Accept, Accept-Language");
  expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  expect(response.headers.get("etag")).toStartWith('W/"');

  const html = await response.text();
  expect(html).toStartWith("<!doctype html>");
  expect(html).toContain('<html lang="en" dir="ltr">');
  expect(html).toContain(`<h1>${enDev.apiHeading}</h1>`);
  expect(html).toContain(`<h2>${enDev.otherApis}</h2>`);
  expect(html).toContain(`<h2>${enDev.methods}</h2>`);
  expect(html).toContain("<code>track.scrobble</code>");
  expect(html).toContain('<a href="/settings/applications">');
  expect(html).toContain(`<title>${enDev.apiHeading}</title>`);
});

test("renders the help page with in-page navigation", async () => {
  const response = await docsRoutes["/help"](request("/help"));
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain(`<h1>${enDev.helpHeading}</h1>`);
  expect(html).toContain(`<h2>${enDev.onThisPage}</h2>`);
  expect(html).toContain(`<h2>${enDev.developers}</h2>`);
  expect(html).toContain('<a href="/developers">');
});

test("answers conditional requests without a body", async () => {
  const first = await docsRoutes["/developers"](request("/developers"));
  const etag = first.headers.get("etag")!;

  const cached = await docsRoutes["/developers"](request("/developers", { "if-none-match": etag }));
  expect(cached.status).toBe(304);
  expect(await cached.text()).toBe("");
  expect(cached.headers.get("etag")).toBe(etag);
});

test("localizes documentation from Accept-Language", async () => {
  const response = await docsRoutes["/developers"](request("/developers", { "accept-language": "es-ES,es;q=0.9" }));
  expect(response.headers.get("content-language")).toBe("es");
  const html = await response.text();
  expect(html).toContain('<html lang="es" dir="ltr">');
  expect(html).toContain(`<h1>${esDev.apiHeading}</h1>`);
  expect(html).toContain(`<h2>${esDev.otherApis}</h2>`);

  const fallback = await docsRoutes["/developers"](request("/developers", { "accept-language": "xx" }));
  expect(fallback.headers.get("content-language")).toBe("en");
  expect(await fallback.text()).toContain(`<h1>${enDev.apiHeading}</h1>`);
});

test("returns Markdown when the client asks for it", async () => {
  const response = await docsRoutes["/developers"](request("/developers", { accept: "text/markdown" }));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
  expect(response.headers.get("content-language")).toBe("en");
  expect(response.headers.get("vary")).toBe("Accept, Accept-Language");
  expect(response.headers.get("link")).toBe('<https://sonosphere.test/developers>; rel="canonical"');

  const body = await response.text();
  expect(body).toStartWith(`# ${enDev.apiHeading}\n\n`);
  expect(body).toContain("```");
  expect(body).toContain("[");
});

test("serves the .md routes and always negotiates language", async () => {
  const english = await docsRoutes["/developers.md"](request("/developers.md"));
  expect(english.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
  expect(english.headers.get("vary")).toBe("Accept-Language");
  expect(await english.text()).toContain(`# ${enDev.apiHeading}`);

  const spanish = await docsRoutes["/developers.md"](request("/developers.md", { "accept-language": "es" }));
  expect(spanish.headers.get("content-language")).toBe("es");
  const body = await spanish.text();
  expect(body).toContain(`# ${esDev.apiHeading}`);
  expect(body).not.toContain(`# ${enDev.apiHeading}`);
});

test("docMarkdown negotiates header based caching", async () => {
  const negotiated = await docMarkdown(request("/help", { accept: "text/markdown" }), "/help", true);
  expect(negotiated.headers.get("vary")).toBe("Accept, Accept-Language");
  expect(negotiated.headers.get("link")).toBe('<https://sonosphere.test/help>; rel="canonical"');

  const plain = await docMarkdown(request("/help"), "/help");
  expect(plain.headers.get("vary")).toBe("Accept-Language");
  expect(await plain.text()).toContain(`# ${enDev.helpHeading}`);
});

test("serves HTML when the client does not ask for Markdown", async () => {
  const response = await docResponse(request("/developers", { accept: "text/html" }), "/developers");
  expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
});

test("llms.txt lists every page in Markdown and the full corpus link", async () => {
  const response = llmsTxt();
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("public, max-age=3600");

  const body = await response.text();
  expect(body).toStartWith("# Sonosphere\n\n> Sonosphere is a scrobbling service");
  expect(body).toContain("## Docs");
  expect(body).toContain(`- [${english("apiHeading")}](https://sonosphere.test/developers.md)`);
  expect(body).toContain(`- [${english("helpHeading")}](https://sonosphere.test/help.md)`);
  expect(body).toContain("## Optional");
  expect(body).toContain("[Full documentation](https://sonosphere.test/llms-full.txt)");
  expect(body).toEndWith("\n");
});

test("llms-full.txt concatenates every page as Markdown", async () => {
  const response = docsRoutes["/llms-full.txt"]();
  expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");

  const body = await response.text();
  expect(body).toContain(`# ${enDev.apiHeading}`);
  expect(body).toContain(`# ${enDev.helpHeading}`);
  expect(body).toContain("\n---\n");
  expect(body).toEndWith("\n");
});
