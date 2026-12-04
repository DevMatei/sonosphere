import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Viewer } from "../http";
import type { AuditRow } from "../../shared/admin";

const AT = 1_800_000_000;
const DAY = 86400;

const admin = {
  id: 1,
  username: "admin",
  banned: false,
  suspended: false,
  role: "admin",
  isAdmin: true,
} as Viewer;
const moderator = { ...admin, id: 2, username: "moderator", role: "moderator" } as Viewer;
const member = { ...admin, id: 3, username: "member", role: "user", isAdmin: false } as Viewer;

const totals = {
  users: 10,
  newUsers7: 2,
  newUsers30: 4,
  active7: 3,
  scrobbles: 50,
  scrobbles7: 20,
  importedScrobbles: 5,
  importedScrobbles7: 2,
  openReports: 1,
  openFlags: 0,
  reports7: 1,
  suspended: 0,
  banned: 1,
  admins: 1,
  moderators: 1,
  shouts7: 2,
  journals7: 1,
  wikis7: 1,
  artists: 5,
  albums: 6,
  tracks: 7,
  lockedWikis: 0,
};
const series = { scrobbles: [], signups: [], reports: [], posts: [] };
const recent: AuditRow[] = [];
const mail = { sent: 4, opened: 2, clicked: 1 };

const state = {
  user: admin as Viewer | null,
  actor: admin as Viewer | null,
  responses: [] as unknown[][],
  queries: [] as { sql: string; params: unknown[] }[],
  dashboardCalls: [] as string[],
  audits: [] as unknown[],
  directory: "",
};

mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: state.user, actor: state.actor }),
  impersonating: (user: Viewer | null, actor: Viewer | null) => !!user && !!actor && user.id !== actor.id,
  tokenOf: () => "",
}));
mock.module("../site/roles", () => ({
  isStaff: (u: Viewer | null) => !!u && !u.banned && (u.isAdmin || u.role === "moderator"),
  isAdmin: (u: Viewer | null) => !!u && !u.banned && u.isAdmin && u.role !== "moderator",
  configAdminIds: async () => [],
}));
mock.module("../site/audit", () => ({
  audit: async (...args: unknown[]) => {
    state.audits.push(args);
  },
}));
mock.module("../site/repo", () => ({
  auditRows: async (...args: unknown[]) => {
    state.dashboardCalls.push(`audit:${args.join(":")}`);
    return recent;
  },
}));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
mock.module("../util", () => ({ now: () => AT }));
mock.module("../db/client", () => ({
  pg: async (strings: TemplateStringsArray, ...params: unknown[]) => {
    state.queries.push({ sql: strings.join("?"), params });
    return state.responses.shift() ?? [];
  },
}));
mock.module("./dashboard.repo", () => ({
  totals: async (t: number) => {
    state.dashboardCalls.push(`totals:${t}`);
    return totals;
  },
  activity: async (from: number, days: number) => {
    state.dashboardCalls.push(`activity:${from}:${days}`);
    return series;
  },
  newestUsers: async (limit: number) => {
    state.dashboardCalls.push(`newest:${limit}`);
    return [];
  },
}));
mock.module("../mail/routes", () => ({
  mailStats: async (from: number) => {
    state.dashboardCalls.push(`mail:${from}`);
    return mail;
  },
}));

const { router } = await import("./dashboard");

function request(path: string, method = "GET", body?: Record<string, unknown>) {
  return router.handle(
    new Request(`https://sonosphere.test${path}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    })
  );
}

beforeEach(async () => {
  state.user = admin;
  state.actor = admin;
  state.responses = [];
  state.queries = [];
  state.dashboardCalls = [];
  state.audits = [];
  state.directory = await mkdtemp(join(tmpdir(), "sonosphere-admin-dashboard-"));
  process.env.DATABASE_RESTART_QUEUE = state.directory;
});

afterEach(async () => {
  delete process.env.DATABASE_RESTART_QUEUE;
  await rm(state.directory, { recursive: true, force: true });
});

test("the dashboard combines totals, thirty daily buckets, newest users and mail stats", async () => {
  const response = await request("/api/admin/dashboard");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    totals,
    series,
    recentUsers: [],
    recentActions: recent,
    mail30: mail,
  });
  const today = Math.floor(AT / DAY) * DAY;
  expect(state.dashboardCalls).toEqual([
    `totals:${AT}`,
    `activity:${today - 29 * DAY}:30`,
    "newest:8",
    "audit::10:0",
    `mail:${AT - 30 * DAY}`,
  ]);
});

test("a moderator can read the dashboard", async () => {
  state.user = moderator;
  state.actor = moderator;

  const response = await request("/api/admin/dashboard");

  expect(response.status).toBe(200);
  expect(state.dashboardCalls).toContain(`totals:${AT}`);
});

test("database activity omits the observer row and query stats when pg_stat_statements is off", async () => {
  state.responses = [
    [
      {
        computeQueryId: "off",
        statsEnabled: false,
        pid: 1,
        queryId: null,
        backendType: "client backend",
        state: "active",
        fingerprint: "abc",
        waitType: null,
        waitEvent: null,
        blockers: [],
        querySeconds: 0.1,
        transactionSeconds: 0.1,
      },
      {
        computeQueryId: "off",
        statsEnabled: false,
        pid: 2,
        queryId: null,
        backendType: "client backend",
        state: "idle in transaction",
        fingerprint: "def",
        waitType: null,
        waitEvent: null,
        blockers: [],
        querySeconds: null,
        transactionSeconds: 2,
      },
    ],
  ];

  const response = await request("/api/admin/database-activity");
  const body = (await response.json()) as Record<string, unknown>;

  expect(response.status).toBe(200);
  expect(body).toEqual({
    computeQueryId: "off",
    sessions: [
      {
        pid: 2,
        queryId: null,
        backendType: "client backend",
        state: "idle in transaction",
        fingerprint: "def",
        waitType: null,
        waitEvent: null,
        blockers: [],
        querySeconds: null,
        transactionSeconds: 2,
      },
    ],
    statements: null,
    statsSince: null,
  });
  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.sql).toContain("pg_stat_activity");
});

test("database activity includes query stats and their reset time when available", async () => {
  state.responses = [
    [
      {
        computeQueryId: "on",
        statsEnabled: true,
        pid: 1,
        queryId: "9",
        backendType: "client backend",
        state: "active",
      },
    ],
    [
      {
        queryId: "9",
        operation: "SELECT",
        tables: ["users"],
        calls: 3,
        totalMs: 12,
        meanMs: 4,
        maxMs: 8,
        readBlocks: 2,
      },
    ],
    [{ since: "2026-01-01 00:00:00+00" }],
  ];

  const response = await request("/api/admin/database-activity");
  const body = (await response.json()) as {
    statements: { queryId: string }[];
    statsSince: string;
  };

  expect(response.status).toBe(200);
  expect(body.statements[0]!.queryId).toBe("9");
  expect(body.statsSince).toBe("2026-01-01 00:00:00+00");
  expect(state.queries).toHaveLength(3);
  expect(state.queries[1]!.sql).toContain("pg_stat_statements");
  expect(state.queries[2]!.sql).toContain("pg_stat_statements_info");
});

test("a database restart request is queued once and audited", async () => {
  const first = await request("/api/admin/database-restart", "POST", {});
  expect(first.status).toBe(200);
  expect(await first.json()).toEqual({ ok: true });
  expect(state.audits).toHaveLength(1);

  const second = await request("/api/admin/database-restart", "POST", {});
  expect(second.status).toBe(409);
  expect(await second.json()).toEqual({ error: "A database restart is already queued or in progress." });
  expect(state.audits).toHaveLength(2);
});

test("a handled marker blocks a restart before anything is queued", async () => {
  await writeFile(join(state.directory, "database-restart.handled"), "");

  const response = await request("/api/admin/database-restart", "POST", {});

  expect(response.status).toBe(409);
  expect(state.audits).toEqual([]);
});

test("a restart is unavailable when no queue is configured", async () => {
  delete process.env.DATABASE_RESTART_QUEUE;

  const response = await request("/api/admin/database-restart", "POST", {});

  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "Database restart is unavailable on this instance." });
  expect(state.audits).toEqual([]);
});

test("a moderator cannot queue a restart or read database activity", async () => {
  state.user = moderator;
  state.actor = moderator;

  expect((await request("/api/admin/database-restart", "POST", {})).status).toBe(403);
  expect((await request("/api/admin/database-activity")).status).toBe(403);
  expect(state.audits).toEqual([]);
  expect(state.queries).toEqual([]);
});

test("a member cannot read the dashboard", async () => {
  state.user = member;
  state.actor = member;

  expect((await request("/api/admin/dashboard")).status).toBe(403);
  expect(state.dashboardCalls).toEqual([]);
});
