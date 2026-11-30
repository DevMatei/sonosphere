import { afterAll, expect, test } from "bun:test";
import arCommon from "../shared/i18n/ar/common";
import enCommon from "../shared/i18n/en/common";
import frCommon from "../shared/i18n/fr/common";

const previousNodeEnv = process.env.NODE_ENV;
process.env.NODE_ENV = "test";
const { pwaRoutes } = await import(`./pwa.ts?test=${crypto.randomUUID()}`);

afterAll(() => {
  if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = previousNodeEnv;
});

const offline = (headers: Record<string, string> = {}, query = "") =>
  pwaRoutes["/offline"](new Request(`https://sonosphere.test/offline${query}`, { headers }));

const pngSize = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
};

test("serves the web app manifest with revalidation", async () => {
  const response = pwaRoutes["/manifest.webmanifest"]();
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/manifest+json");
  expect(response.headers.get("cache-control")).toBe("no-cache");
  const body = await response.text();
  expect(body).toBe(await Bun.file(new URL("../src/manifest.webmanifest", import.meta.url)).text());
  expect(JSON.parse(body)).toMatchObject({ id: "/", name: "Sonosphere", start_url: "/" });
});

test("serves the service worker from the source tree in development", async () => {
  const response = pwaRoutes["/sw.js"]();
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("no-cache");
  expect(response.headers.get("service-worker-allowed")).toBe("/");
  expect(await response.text()).toBe(await Bun.file(new URL("../src/sw.js", import.meta.url)).text());
});

test("renders the offline page in English by default", async () => {
  const response = await offline();
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("vary")).toBe("Accept-Language");
  expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");

  const html = await response.text();
  expect(html).toContain('<html lang="en" dir="ltr">');
  expect(html).toContain("<title>You&apos;re offline | Sonosphere</title>");
  expect(html).toContain("Reconnect to use Sonosphere, then try again.");
  expect(html).toContain(`>${enCommon.tryAgain}</button>`);
});

test("uses the language picked in the app before the browser's", async () => {
  const arabic = await offline({ "accept-language": "en-US" }, "?lang=ar");
  expect(arabic.headers.get("content-language")).toBeNull();
  const html = await arabic.text();
  expect(html).toContain('<html lang="ar" dir="rtl">');
  expect(html).toContain("أنت غير متصل");
  expect(html).toContain(`>${arCommon.tryAgain}</button>`);
});

test("falls back to Accept-Language and ignores unknown picks", async () => {
  const french = await (await offline({ "accept-language": "fr-FR,fr;q=0.9" })).text();
  expect(french).toContain('<html lang="fr" dir="ltr">');
  expect(french).toContain("Tu es hors ligne");
  expect(french).toContain(`>${frCommon.tryAgain}</button>`);

  const german = await (await offline({ "accept-language": "de" }, "?lang=xx")).text();
  expect(german).toContain('<html lang="de" dir="ltr">');
  expect(german).toContain("Du bist offline");
});

test("escapes the offline copy placed in HTML", async () => {
  const html = await (await offline({}, "?lang=en")).text();
  expect(html).not.toContain("<script>alert");
  expect(html).toContain("You&apos;re offline");
});

test("renders install icons at the requested sizes", async () => {
  const cases = [
    ["/pwa/icon-192.png", 192, 192],
    ["/pwa/icon-512.png", 512, 512],
    ["/pwa/maskable-512.png", 512, 512],
  ] as const;

  for (const [path, width, height] of cases) {
    const response = pwaRoutes[path]();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe("public, max-age=86400");
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(pngSize(bytes)).toEqual({ width, height });
  }
});

test("reuses generated icon bytes", async () => {
  const first = new Uint8Array(await pwaRoutes["/pwa/icon-512.png"]().arrayBuffer());
  const second = new Uint8Array(await pwaRoutes["/pwa/icon-512.png"]().arrayBuffer());
  expect(second).toEqual(first);
});
