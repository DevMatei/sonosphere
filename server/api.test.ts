import { afterAll, expect, mock, test } from "bun:test";

mock.module("./db/client", () => ({
  db: {},
  pg: {},
  importDb: {},
  importPg: {},
  housekeepingDb: {},
  housekeepingPg: {},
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
  importTransact: async () => {
    throw new Error("unexpected transaction");
  },
  importTransactRetry: async () => {
    throw new Error("unexpected transaction");
  },
  housekeepingTransactRetry: async () => {
    throw new Error("unexpected transaction");
  },
}));

const previousSiteUrl = process.env.SITE_URL;
process.env.SITE_URL = "https://sonosphere.test";
const { api } = await import(`./api.ts?test=${crypto.randomUUID()}`);

afterAll(() => {
  if (previousSiteUrl === undefined) delete process.env.SITE_URL;
  else process.env.SITE_URL = previousSiteUrl;
});

const request = (path: string, init?: RequestInit) => api.handle(new Request(`https://sonosphere.test${path}`, init));

const errorOf = async (response: Response) => ((await response.json()) as { error: string }).error;

test("is the composed API router", async () => {
  const response = await request("/api/does-not-exist");
  expect(response.status).toBe(404);
  expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await errorOf(response)).toBe("Not found");
});

test("serves routes registered by included modules", async () => {
  const short = await request("/api/short/alice");
  expect(short.status).toBe(302);
  expect(short.headers.get("location")).toBe("https://sonosphere.test/user/alice");

  const mail = await request("/api/mail/not-a-token/go");
  expect(mail.status).toBe(302);
  expect(mail.headers.get("location")).toBe("https://sonosphere.test");
});

test("only matches the registered method", async () => {
  const response = await request("/api/short/alice", { method: "POST" });
  expect(response.status).toBe(404);
});

test("refuses cross-site writes before dispatching", async () => {
  const response = await request("/api/short/alice", {
    method: "POST",
    headers: { origin: "https://elsewhere.test" },
  });
  expect(response.status).toBe(403);
  expect(await errorOf(response)).toBe("Cross-site request refused");
});

test("localizes router-level errors", async () => {
  const response = await request("/api/does-not-exist", { headers: { "x-locale": "es" } });
  expect(await errorOf(response)).toBe("No encontrado");
});
