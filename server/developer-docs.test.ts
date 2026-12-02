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
const { docMarkdown, docsRoutes, llmsTxt } = await import(`./developer-docs.ts?test=${crypto.randomUUID()}`);

afterAll(() => {
  if (previousSiteUrl === undefined) delete process.env.SITE_URL;
  else process.env.SITE_URL = previousSiteUrl;
});

const request = (path: string, headers: Record<string, string> = {}) =>
  new Request(`https://sonosphere.test${path}`, { headers });
const english = (key: keyof typeof enDev) => enDev[key];

test("publishes every documentation route", () => {
  expect(Object.keys(docsRoutes)).toEqual(["/llms.txt", "/llms-full.txt", "/developers.md", "/help.md"]);
});

test("answers conditional requests without a body", async () => {
  const first = await docsRoutes["/developers.md"](request("/developers.md"));
  const etag = first.headers.get("etag")!;

  const cached = await docsRoutes["/developers.md"](request("/developers.md", { "if-none-match": etag }));
  expect(cached.status).toBe(304);
  expect(await cached.text()).toBe("");
  expect(cached.headers.get("etag")).toBe(etag);
});

test("returns Markdown when the client asks for it", async () => {
  const response = await docMarkdown(request("/developers", { accept: "text/markdown" }), "/developers", true);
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
