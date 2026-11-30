import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Viewer } from "../http";
import { digest } from "../util";

const member = {
  id: 7,
  username: "member",
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
} as Viewer;

const state = {
  denied: false,
  token: "abc123",
  rows: [] as [string, string, string, number, number, boolean][],
  deleteRows: [] as string[],
  wait: 0,
  disconnects: [] as number[],
  queries: [] as { sql: string; params: unknown[] }[],
};

const tx = drizzle(async (sql, params) => {
  state.queries.push({ sql, params });
  if (sql.startsWith('select "id", "user_agent", "ip"')) return { rows: state.rows };
  if (sql.startsWith('delete from "sessions"') && sql.includes("returning"))
    return { rows: state.deleteRows.map((id) => [id]) };
  if (sql.startsWith('delete from "sessions"')) return { rows: [] };
  throw new Error(`Unexpected query: ${sql}`);
});

mock.module("../db/client", () => ({ db: tx, transact: async <T>(fn: (tx: unknown) => Promise<T>) => fn(tx) }));
mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: member, actor: member }),
  impersonating: () => false,
  tokenOf: () => state.token,
  SESSION_LIFE: 60 * 60 * 24 * 365,
}));
mock.module("../site/roles", () => ({
  isStaff: (u: Viewer | null) => !!u && !u.banned && (u.isAdmin || u.role === "moderator"),
  isAdmin: (u: Viewer | null) => !!u && !u.banned && u.isAdmin,
}));
mock.module("../site/audit", () => ({ audit: async () => {} }));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => state.wait,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
mock.module("../guards", () => ({
  owner: () => {
    if (state.denied) guardFail();
    return member;
  },
}));
mock.module("../realtime", () => ({
  disconnect: (userId: number) => state.disconnects.push(userId),
}));

const { router } = await import("./sessions");
const { HttpError } = await import("../http");
const guardFail = (): never => {
  throw new HttpError(403, "notWhileImpersonating");
};

const request = (path: string, method = "GET", body?: unknown) =>
  router.handle(
    new Request(`https://sonosphere.test${path}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    })
  );

beforeEach(() => {
  state.denied = false;
  state.token = "abc123";
  state.rows = [];
  state.deleteRows = [];
  state.wait = 0;
  state.disconnects = [];
  state.queries = [];
});

test("the session list is ordered by the database and marks the current browser", async () => {
  state.rows = [
    ["id-one", "Firefox", "203.0.113.1", 100, 200, true],
    ["id-two", "", "203.0.113.2", 300, 0, false],
  ];
  const response = await request("/api/me/sessions");
  expect(await response.json()).toEqual({
    items: [
      { id: "id-one", userAgent: "Firefox", ip: "203.0.113.1", createdAt: 100, lastSeenAt: 200, current: true },
      { id: "id-two", userAgent: "", ip: "203.0.113.2", createdAt: 300, lastSeenAt: 300, current: false },
    ],
  });
  const query = state.queries[0]!;
  expect(query.params[0]).toBe(digest("abc123"));
  expect(query.params[1]).toBe(7);
  expect(query.sql).toContain('"sessions"."created_at" >');
});

test("an impersonated session cannot read or revoke sessions", async () => {
  state.denied = true;
  expect((await request("/api/me/sessions")).status).toBe(403);
  expect((await request("/api/me/sessions/revoke", "POST", { others: true })).status).toBe(403);
});

test("revoking all other sessions keeps the current one and disconnects", async () => {
  const response = await request("/api/me/sessions/revoke", "POST", { others: true });
  expect(await response.json()).toEqual({ ok: true });
  const query = state.queries[0]!;
  expect(query.sql).toStartWith('delete from "sessions"');
  expect(query.params).toEqual([7, digest("abc123")]);
  expect(state.disconnects).toEqual([7]);
});

test("an invalid session id is refused before a delete", async () => {
  for (const id of [undefined, "", "not-hex", "a".repeat(31), "A".repeat(32)]) {
    const response = await request("/api/me/sessions/revoke", "POST", { id });
    expect(response.status).toBe(400);
  }
  expect(state.queries).toEqual([]);
});

test("revoking one session scopes the delete to the owner and current token", async () => {
  state.deleteRows = ["a".repeat(32)];
  const response = await request("/api/me/sessions/revoke", "POST", { id: "a".repeat(32) });
  expect(await response.json()).toEqual({ ok: true });
  const query = state.queries[0]!;
  expect(query.params).toEqual([7, "a".repeat(32), digest("abc123")]);
  expect(state.disconnects).toEqual([7]);
});

test("an unknown session id is a 404", async () => {
  const response = await request("/api/me/sessions/revoke", "POST", { id: "b".repeat(32) });
  expect(response.status).toBe(404);
  expect(state.disconnects).toEqual([]);
});

test("session revocation is throttled", async () => {
  state.wait = 42;
  const response = await request("/api/me/sessions/revoke", "POST", { others: true });
  expect(response.status).toBe(429);
  expect(response.headers.get("retry-after")).toBe("42");
  expect(state.queries).toEqual([]);
});
