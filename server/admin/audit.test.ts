import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";
import type { AuditRow } from "../../shared/admin";

const staffMember = {
  id: 7,
  username: "moderator",
  banned: false,
  suspended: false,
  role: "moderator",
  isAdmin: true,
} as Viewer;
const member = { ...staffMember, id: 8, username: "member", role: "user", isAdmin: false } as Viewer;

const row: AuditRow = {
  id: 1,
  actor: "admin",
  action: "user.ban",
  targetType: "user",
  targetId: 3,
  label: "spammer",
  subject: "spammer",
  note: "Repeated spam",
  data: {},
  createdAt: 100,
};

const state = {
  user: staffMember as Viewer | null,
  actor: staffMember as Viewer | null,
  items: [] as AuditRow[],
  total: 0,
  actors: [] as string[],
  actions: [] as string[],
  calls: [] as unknown[],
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
mock.module("../site/audit", () => ({ audit: async () => {} }));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
mock.module("./audit.repo", () => ({
  entries: async (filter: unknown, pg: unknown) => {
    state.calls.push({ filter, pg });
    return { items: state.items, total: state.total };
  },
  actors: async () => state.actors,
  actions: async () => state.actions,
}));

const { router } = await import("./audit");

function request(path: string, method = "GET", body?: Record<string, unknown>) {
  return router.handle(
    new Request(`https://sonosphere.test${path}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    })
  );
}

beforeEach(() => {
  state.user = staffMember;
  state.actor = staffMember;
  state.items = [];
  state.total = 0;
  state.actors = [];
  state.actions = [];
  state.calls = [];
});

test("the audit list defaults to the first fifty entries with every filter empty", async () => {
  state.items = [row];
  state.total = 1;
  state.actors = ["admin", "Automatic"];
  state.actions = ["user.ban"];

  const response = await request("/api/admin/audit");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    items: [row],
    total: 1,
    limit: 50,
    page: 1,
    offset: 0,
    actors: ["admin", "Automatic"],
    actions: ["user.ban"],
  });
  expect(state.calls).toEqual([
    {
      filter: { actor: "", action: "", subject: "", term: "", automatic: false },
      pg: { limit: 50, page: 1, offset: 0 },
    },
  ]);
});

test("query filters are trimmed and automatic entries can be included", async () => {
  await request("/api/admin/audit?actor=Ada&action=user&user=Spammer&q=%20spam%20&automatic=1&limit=10&page=3");

  expect(state.calls).toEqual([
    {
      filter: { actor: "Ada", action: "user", subject: "Spammer", term: "spam", automatic: true },
      pg: { limit: 10, page: 3, offset: 20 },
    },
  ]);
});

test("an empty automatic flag does not include automatic entries", async () => {
  await request("/api/admin/audit?automatic=0");

  expect((state.calls[0] as { filter: { automatic: boolean } }).filter.automatic).toBe(false);
});

test("members and anonymous visitors cannot read the audit log", async () => {
  state.user = member;
  state.actor = member;
  const denied = await request("/api/admin/audit");
  expect(denied.status).toBe(403);
  expect(state.calls).toEqual([]);

  state.user = null;
  state.actor = null;
  const anonymous = await request("/api/admin/audit");
  expect(anonymous.status).toBe(401);
  expect(state.calls).toEqual([]);
});
