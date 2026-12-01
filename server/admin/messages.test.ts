import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";

const admin = {
  id: 1,
  username: "admin",
  emailVerifiedAt: 1,
  banned: false,
  suspended: false,
  role: "admin",
  isAdmin: true,
} as Viewer;
const moderator = { ...admin, id: 2, username: "moderator", role: "moderator" } as Viewer;
const member = { ...admin, id: 3, username: "member", role: "user", isAdmin: false } as Viewer;

const alice = {
  id: 9,
  username: "alice",
  imageId: "img-a",
  role: "user",
  isAdmin: false,
  banned: false,
  suspended: false,
  dmMuted: false,
} as Viewer;
const bob = {
  id: 10,
  username: "bob",
  imageId: null,
  role: "user",
  isAdmin: false,
  banned: false,
  suspended: true,
  dmMuted: true,
} as Viewer;

const thread = {
  id: 4,
  status: "active",
  requesterId: 9,
  createdAt: 100,
  lastAt: 200,
  userLo: 9,
  userHi: 10,
};

const state = {
  user: admin as Viewer | null,
  actor: admin as Viewer | null,
  users: new Map<number, Viewer | null>([
    [9, alice],
    [10, bob],
  ]),
  byName: new Map<string, Viewer | null>([["alice", alice]]),
  threads: [] as (typeof thread)[],
  threadTotal: 0,
  counts: { messages: 3, deleted: 1, reports: 2 },
  thread: null as typeof thread | null,
  read: null as { createdAt: number; note: string } | null,
  rows: [] as Record<string, unknown>[],
  message: null as Record<string, unknown> | null,
  closed: 0,
  flags: [] as Record<string, unknown>[],
  flagTotal: 0,
  threadsDay: 0,
  flag: null as Record<string, unknown> | null,
  muted: null as boolean | null,
  calls: [] as unknown[][],
  audits: [] as unknown[][],
  deletedEntry: null as Record<string, unknown> | null,
};

mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: state.user, actor: state.actor }),
  impersonating: (user: Viewer | null, actor: Viewer | null) => !!user && !!actor && user.id !== actor.id,
  tokenOf: () => "",
}));
mock.module("../access/service", () => ({ targetRoles: async () => new Map() }));
mock.module("../site/roles", () => ({
  isStaff: (u: Viewer | null) => !!u && !u.banned && (u.isAdmin || u.role === "moderator"),
  isAdmin: (u: Viewer | null) => !!u && !u.banned && u.isAdmin && u.role !== "moderator",
  roleOf: (u: Viewer | null) =>
    !u || !u.isAdmin || u.banned ? "user" : u.role === "moderator" ? "moderator" : "admin",
  configAdminIds: async () => [],
}));
mock.module("../site/audit", () => ({
  audit: async (...args: unknown[]) => {
    state.audits.push(args);
  },
}));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
mock.module("../users/repo", () => ({
  findById: async (...args: unknown[]) => {
    state.calls.push(["findById", ...args]);
    return state.users.get(Number(args[0])) ?? null;
  },
  findByIds: async (...args: unknown[]) => {
    state.calls.push(["findByIds", ...args]);
    const ids = args[0] as number[];
    return ids.flatMap((id) => {
      const u = state.users.get(id);
      return u ? [u] : [];
    });
  },
  findByName: async (...args: unknown[]) => {
    state.calls.push(["findByName", ...args]);
    return state.byName.get(String(args[0])) ?? null;
  },
}));
mock.module("../users/service", () => ({
  requireUser: async (...args: unknown[]) => {
    state.calls.push(["requireUser", ...args]);
    return state.users.get(Number(args[0])) ?? alice;
  },
}));
mock.module("./users.repo", () => ({
  setDmMuted: async (...args: unknown[]) => {
    state.calls.push(["setDmMuted", ...args]);
    state.muted = Boolean(args[1]);
  },
}));
mock.module("./messages.repo", () => ({
  openFlagCount: async () => 3,
  listThreads: async (...args: unknown[]) => {
    state.calls.push(["listThreads", ...args]);
    return { rows: state.threads, total: state.threadTotal };
  },
  findThread: async (...args: unknown[]) => {
    state.calls.push(["findThread", ...args]);
    return state.thread;
  },
  threadCountsFor: async (...args: unknown[]) => {
    state.calls.push(["threadCountsFor", ...args]);
    const ids = args[0] as number[];
    return new Map(ids.map((id) => [id, state.counts]));
  },
  recentRead: async (...args: unknown[]) => {
    state.calls.push(["recentRead", ...args]);
    return state.read;
  },
  transcript: async (...args: unknown[]) => {
    state.calls.push(["transcript", ...args]);
    return state.rows;
  },
  findMessage: async (...args: unknown[]) => {
    state.calls.push(["findMessage", ...args]);
    return state.message;
  },
  deleteMessage: async (...args: unknown[]) => {
    state.calls.push(["deleteMessage", ...args]);
    const entry = args[3] as (closed: number) => Record<string, unknown>;
    state.deletedEntry = entry(state.closed);
    return state.closed;
  },
  listFlags: async (...args: unknown[]) => {
    state.calls.push(["listFlags", ...args]);
    return { rows: state.flags, total: state.flagTotal };
  },
  threadsStartedByDay: async (...args: unknown[]) => {
    state.calls.push(["threadsStartedByDay", ...args]);
    return new Map([[9, state.threadsDay]]);
  },
  findFlag: async (...args: unknown[]) => {
    state.calls.push(["findFlag", ...args]);
    return state.flag;
  },
  resolveFlag: async (...args: unknown[]) => {
    state.calls.push(["resolveFlag", ...args]);
  },
}));

const { router } = await import("./messages");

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
  state.user = admin;
  state.actor = admin;
  state.users = new Map<number, Viewer | null>([
    [9, alice],
    [10, bob],
  ]);
  state.byName = new Map<string, Viewer | null>([["alice", alice]]);
  state.threads = [];
  state.threadTotal = 0;
  state.counts = { messages: 3, deleted: 1, reports: 2 };
  state.thread = null;
  state.read = null;
  state.rows = [];
  state.message = null;
  state.closed = 0;
  state.flags = [];
  state.flagTotal = 0;
  state.threadsDay = 0;
  state.flag = null;
  state.muted = null;
  state.calls = [];
  state.audits = [];
  state.deletedEntry = null;
});

test("staff can read the open dm flag count", async () => {
  state.user = moderator;
  state.actor = moderator;

  const response = await request("/api/admin/dm/summary");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ openFlags: 3 });
});

test("the thread list resolves both people and applies the search filters", async () => {
  state.threads = [thread];
  state.threadTotal = 1;

  const response = await request("/api/admin/dm/threads?q=%20Hello%20&user=alice&status=active&limit=5&page=2");
  const body = (await response.json()) as {
    items: Record<string, unknown>[];
    total: number;
    user: string | null;
  };

  expect(response.status).toBe(200);
  expect(body.total).toBe(1);
  expect(body.user).toBe("alice");
  expect(body.items[0]).toEqual({
    id: 4,
    status: "active",
    requester: "alice",
    createdAt: 100,
    lastAt: 200,
    users: [
      { id: 9, username: "alice", image: "img-a", role: "user", suspended: false, banned: false, dmMuted: false },
      { id: 10, username: "bob", image: null, role: "user", suspended: true, banned: false, dmMuted: true },
    ],
    messages: 3,
    deleted: 1,
    reports: 2,
  });
  expect(state.calls.find((call) => call[0] === "listThreads")).toEqual([
    "listThreads",
    { userId: 9, pattern: "%hello%", status: "active" },
    5,
    5,
  ]);
});

test("an unknown user search reports the typed name with no matching id", async () => {
  await request("/api/admin/dm/threads?user=Nobody");

  expect(state.calls.find((call) => call[0] === "listThreads")).toEqual([
    "listThreads",
    { userId: 0, pattern: null, status: null },
    25,
    0,
  ]);
  const body = await (await request("/api/admin/dm/threads?user=Nobody")).json();
  expect(body.user).toBe("Nobody");
});

test("a transcript stays locked until an admin records a read reason", async () => {
  state.thread = thread;

  const locked = await request("/api/admin/dm/threads/4");

  expect(locked.status).toBe(200);
  expect(await locked.json()).toEqual({
    thread: expect.objectContaining({ id: 4, messages: 3, deleted: 1, reports: 2 }),
    locked: true,
    window: 1800,
  });
  expect(state.calls.some((call) => call[0] === "transcript")).toBe(false);
});

test("an open transcript returns the newest fifty messages oldest first", async () => {
  state.thread = thread;
  state.read = { createdAt: 150, note: "Reported abuse" };
  state.rows = [
    { id: 2, senderId: 9, body: "new", createdAt: 200, deletedAt: null, deletedBy: null, deleter: null, reports: 0 },
    {
      id: 1,
      senderId: 10,
      body: "old",
      createdAt: 100,
      deletedAt: 150,
      deletedBy: 10,
      deleter: null,
      reports: 1,
    },
  ];

  const response = await request("/api/admin/dm/threads/4?before=abc");
  const body = (await response.json()) as {
    locked: boolean;
    openedAt: number;
    reason: string;
    more: boolean;
    messages: Record<string, unknown>[];
  };

  expect(response.status).toBe(200);
  expect(body).toMatchObject({ locked: false, openedAt: 150, reason: "Reported abuse", more: false });
  expect(body.messages).toEqual([
    {
      id: 1,
      from: 10,
      body: "old",
      at: 100,
      deletedAt: 150,
      deletedBy: "(deleted account)",
      bySender: true,
      reports: 1,
    },
    { id: 2, from: 9, body: "new", at: 200, deletedAt: null, deletedBy: null, bySender: false, reports: 0 },
  ]);
  expect(state.calls).toContainEqual(["transcript", 4, 2 ** 31 - 1, 51]);
});

test("opening a transcript requires a reason and audits who and why", async () => {
  state.thread = thread;

  const short = await request("/api/admin/dm/threads/4/open", "POST", { note: "  no  " });
  expect(short.status).toBe(400);
  expect(await short.json()).toEqual({ error: "Say why you need to read this conversation" });
  expect(state.audits).toEqual([]);

  const response = await request("/api/admin/dm/threads/4/open", "POST", { note: "  Harassment report  " });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
  expect(state.audits[0]![1]).toEqual({
    action: "dm.read",
    targetType: "dm_thread",
    targetId: 4,
    label: "Conversation between alice and bob",
    note: "Harassment report",
    data: { users: ["alice", "bob"], ids: [9, 10] },
  });
});

test("deleting a message closes its reports and keeps the text out of the audit log", async () => {
  state.message = { id: 30, threadId: 4, senderId: 9, deletedAt: null, userLo: 9, userHi: 10 };
  state.closed = 2;

  const response = await request("/api/admin/dm/messages/30/delete", "POST", { note: "abuse" });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, closedReports: 2 });
  expect(state.calls).toContainEqual(["deleteMessage", admin, 30, "abuse", expect.any(Function)]);
  expect(state.deletedEntry).toEqual({
    action: "dm.delete",
    targetType: "dm",
    targetId: 30,
    label: "Conversation between alice and bob",
    subjectId: 9,
    note: "abuse",
    data: { thread: 4, closedReports: 2 },
  });
});

test("a deleted or missing message is refused", async () => {
  expect((await request("/api/admin/dm/messages/30/delete", "POST", {})).status).toBe(404);

  state.message = { id: 30, threadId: 4, senderId: 9, deletedAt: 100, userLo: 9, userHi: 10 };
  const response = await request("/api/admin/dm/messages/30/delete", "POST", {});
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "That message is already deleted" });
  expect(state.calls.some((call) => call[0] === "deleteMessage")).toBe(false);
});

test("staff can mute a member and unmute anyone but themselves", async () => {
  state.user = moderator;
  state.actor = moderator;
  const target = { ...alice, id: 9 };

  const muted = await request("/api/admin/users/alice/dm-mute", "POST", { muted: true });
  expect(muted.status).toBe(200);
  expect(await muted.json()).toEqual({ muted: true });
  expect(state.muted).toBe(true);
  expect(state.audits[0]![1]).toMatchObject({ action: "dm.mute", targetId: 9, label: "alice", subjectId: 9 });

  state.users.set(9, target);
  const unmuted = await request("/api/admin/users/alice/dm-mute", "POST", { muted: false });
  expect(unmuted.status).toBe(200);
  expect(state.muted).toBe(false);
  expect(state.audits[1]![1]).toMatchObject({ action: "dm.unmute" });

  state.users.set(2, moderator);
  const self = await request("/api/admin/users/2/dm-mute", "POST", { muted: false });
  expect(self.status).toBe(400);
  expect(await self.json()).toEqual({ error: "You can't change your own messaging" });
});

test("the flag list includes the user, resolver and recent thread count", async () => {
  state.flags = [
    {
      flag: {
        id: 7,
        userId: 9,
        kind: "spam",
        detail: "many links",
        sample: "look at this",
        createdAt: 100,
        resolvedAt: null,
      },
      user: alice,
      resolver: null,
    },
  ];
  state.threadTotal = 1;
  state.threadsDay = 4;

  const response = await request("/api/admin/dm/flags?status=open&limit=10");
  const body = (await response.json()) as { items: Record<string, unknown>[]; canRead: boolean };

  expect(response.status).toBe(200);
  expect(body.canRead).toBe(true);
  expect(body.items[0]).toEqual({
    id: 7,
    kind: "spam",
    detail: "many links",
    sample: "look at this",
    createdAt: 100,
    resolvedAt: null,
    resolver: null,
    user: { username: "alice", role: "user", suspended: false, banned: false, dmMuted: false },
    threadsDay: 4,
  });
  expect(state.calls[0]).toEqual(["listFlags", "open", 10, 0]);
  expect(state.calls).toContainEqual(["threadsStartedByDay", [9], expect.any(Number)]);
});

test("a moderator sees flags but cannot read conversations", async () => {
  state.user = moderator;
  state.actor = moderator;

  const list = await request("/api/admin/dm/flags");
  expect(((await list.json()) as { canRead: boolean }).canRead).toBe(false);
  expect((await request("/api/admin/dm/threads")).status).toBe(403);
  expect((await request("/api/admin/dm/threads/4")).status).toBe(403);
});

test("a flag can be resolved once and the action is audited", async () => {
  state.flag = { id: 7, userId: 9, kind: "spam", detail: "many links", resolvedAt: null, username: "alice" };

  const response = await request("/api/admin/dm/flags/7/resolve", "POST", { note: "handled" });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
  expect(state.calls).toContainEqual(["resolveFlag", 7, 1]);
  expect(state.audits[0]![1]).toMatchObject({
    action: "dm.resolve",
    targetType: "user",
    targetId: 9,
    label: "alice",
    note: "handled",
    data: { flag: 7, kind: "spam", detail: "many links" },
  });

  state.flag = {
    id: 7,
    userId: 9,
    kind: "spam",
    detail: "many links",
    resolvedAt: 200,
    username: "alice",
  };
  const again = await request("/api/admin/dm/flags/7/resolve", "POST", {});
  expect(again.status).toBe(400);
  expect(await again.json()).toEqual({ error: "That flag is already resolved" });

  state.flag = null;
  expect((await request("/api/admin/dm/flags/99/resolve", "POST", {})).status).toBe(404);
});

test("members cannot read dm moderation data", async () => {
  state.user = member;
  state.actor = member;

  expect((await request("/api/admin/dm/summary")).status).toBe(403);
  expect((await request("/api/admin/dm/flags")).status).toBe(403);
  expect(state.calls).toEqual([]);
});
