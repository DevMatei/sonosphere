import { expect, test } from "bun:test";
import { devDependencies } from "../package.json";
import { API_REFERENCE_PATH, OPENAPI_PATH } from "../shared/docs";
import dev from "../shared/i18n/en/dev";
import docs from "../shared/i18n/en/openapi";
import { apiReferenceRoutes, scalarAsset, scalarBundle } from "./api-reference";

const routes = apiReferenceRoutes(false);
const fontPath = (family: string) => `${API_REFERENCE_PATH}/${family}-latin-wght-normal.woff2`;

test("names the bundled Scalar asset after the pinned dependency", async () => {
  expect(scalarAsset).toBe(`scalar-${devDependencies["@scalar/api-reference"]}.js`);
  expect(scalarAsset).toMatch(/^scalar-\d+\.\d+\.\d+\.js$/);
  expect(await scalarBundle().exists()).toBe(true);
  expect(scalarBundle().size).toBeGreaterThan(1_000_000);
});

test("publishes the reference page, redirect, script and fonts", () => {
  expect(Object.keys(routes)).toEqual([
    fontPath("source-sans-3"),
    fontPath("radio-canada"),
    "/api-reference",
    API_REFERENCE_PATH,
    `${API_REFERENCE_PATH}/${scalarAsset}`,
  ]);
});

test("redirects the old path permanently", async () => {
  const response = routes["/api-reference"]();
  expect(response.status).toBe(308);
  expect(response.headers.get("location")).toBe(API_REFERENCE_PATH);
  expect(await response.text()).toBe("");
});

test("serves a themed, script-hashed reference page", async () => {
  const response = routes[API_REFERENCE_PATH]();
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(response.headers.get("content-language")).toBe("en");
  expect(response.headers.get("cache-control")).toBe("no-cache");

  const html = await response.text();
  expect(html).toContain(`<title>${docs.title}</title>`);
  expect(html).toContain(`<a href="/developers">${dev.developers}</a>`);
  expect(html).toContain(`<div id="reference"></div>`);
  expect(html).toContain(`<a href="${OPENAPI_PATH}">openapi.json</a>
    </header>`);
  expect(html).toContain('<div id="reference-failed" class="reference-failed" role="alert" hidden>');
  expect(html).toContain(`url: "${OPENAPI_PATH}"`);
  expect(html).toContain(`<script defer src="${API_REFERENCE_PATH}/${scalarAsset}"></script>`);

  const policy = response.headers.get("content-security-policy")!;
  expect(policy).toContain("default-src 'self'");
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).toContain("object-src 'none'");

  const inline = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  expect(typeof inline).toBe("string");
  const hash = new Bun.CryptoHasher("sha256").update(inline!).digest("base64");
  expect(policy).toContain(`script-src 'self' 'sha256-${hash}'`);
});

test("serves the Scalar bundle as an immutable script", () => {
  const response = routes[`${API_REFERENCE_PATH}/${scalarAsset}`]();
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  expect(response.body).not.toBeNull();
});

test("serves the reference fonts with long-lived caching", async () => {
  for (const family of ["source-sans-3", "radio-canada"]) {
    const response = routes[fontPath(family)]();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=604800");
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe("wOF2");
  }
});

test("always exposes the same route set in production mode", () => {
  const production = apiReferenceRoutes(true);
  expect(Object.keys(production)).toEqual(Object.keys(routes));
});
