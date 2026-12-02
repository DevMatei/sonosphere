import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";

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

const report = () => ({
  id: 20,
  targetType: "shout",
  targetId: 12,
  reason: "spam",
  detail: "buy things",
  status: "open",
  outcome: "",
  resolutionNote: "",
  reporter: "reporter",
  resolver: null,
  createdAt: 100,
  resolvedAt: null,
  snapshot: "{}",
});

const author = {
  id: 9,
  username: "author",
  suspended: true,
  banned: false,
  dmMuted: false,
} as Viewer;

const state = {
  user: admin as Viewer | null,
  actor: admin as Viewer | null,
  rows: [] as ReturnType<typeof report>[],
  total: 0,
  live: null as Record<string, unknown> | null,
  snapshot: { text: "snap text", whole: false, where: "snap where", author: "snap author" } as Record<string, unknown>,
  parsed: {} as Record<string, unknown>,
  author: author as Viewer | null,
  others: 0,
  open: 0,
  byType: {} as Record<string, number>,
  byReason: {} as Record<string, number>,
  found: null as ReturnType<typeof report> | null,
  dmRemoved: false,
  groupRemoved: false,
  pairs: [] as unknown[],
  dismissed: 0,
  resolved: 0,
  configured: [] as number[],
  pages: new Map<string, { label: string; link: string }>(),
  calls: [] as unknown[][],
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
  configAdminIds: async () => state.configured,
}));
mock.module("../site/audit", () => ({ audit: async () => {} }));
mock.module("../site/repo", () => ({ parseObject: () => state.parsed }));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
const targetKey = ({ targetType, targetId }: { targetType: string; targetId: number }) => `${targetType}:${targetId}`;
mock.module("../moderation/repo", () => ({
  reportTargetKey: targetKey,
  reportTargets: async (rows: ReturnType<typeof report>[]) => ({
    live: new Map(rows.map((r) => [targetKey(r), state.live])),
    authors: new Map(state.author ? [[state.author.id, state.author]] : []),
  }),
  snapshotOf: () => state.snapshot,
  pagesOf: async () => state.pages,
}));
mock.module("./catalogue", () => ({
  mergeItems: async (...args: unknown[]) => {
    state.calls.push(["merge", ...args]);
    return {};
  },
}));
mock.module("../dm/groups.repo", () => ({
  removed: async (...args: unknown[]) => {
    state.calls.push(["groupRemoved", ...args]);
    return state.groupRemoved;
  },
}));
mock.module("../listening/evidence", () => ({
  listeningPairs: async (...args: unknown[]) => {
    state.calls.push(["pairs", ...args]);
    return state.pairs;
  },
}));
mock.module("./reports.repo", () => ({
  reportTimeline: async (...args: unknown[]) => {
    state.calls.push(["timeline", ...args]);
    return state.found ? [{ kind: "opened", at: 100, actor: "reporter", reason: "spam", note: "buy things" }] : null;
  },
  listReports: async (...args: unknown[]) => {
    state.calls.push(["list", ...args]);
    return { rows: state.rows, total: state.total };
  },
  removedMessages: async (...args: unknown[]) => {
    state.calls.push(["dmRemoved", ...args]);
    return state.dmRemoved ? new Set(args[0] as number[]) : new Set<number>();
  },
  removedGroupMessages: async (...args: unknown[]) => {
    state.calls.push(["groupRemoved", ...args]);
    return state.groupRemoved ? new Set(args[0] as number[]) : new Set<number>();
  },
  otherOpenCounts: async (...args: unknown[]) => {
    state.calls.push(["others", ...args]);
    const rows = args[0] as { targetType: string; targetId: number; status: string }[];
    return new Map(rows.map((r) => [`${r.targetType}:${r.targetId}`, state.others + (r.status === "open" ? 1 : 0)]));
  },
  openCount: async () => state.open,
  facet: async (status: string, by: string) => {
    state.calls.push(["facet", status, by]);
    return by === "type" ? state.byType : state.byReason;
  },
  findReport: async (...args: unknown[]) => {
    state.calls.push(["find", ...args]);
    return state.found;
  },
  dismissAll: async (...args: unknown[]) => {
    state.calls.push(["dismissAll", ...args]);
    return state.dismissed;
  },
  resolve: async (...args: unknown[]) => {
    state.calls.push(["resolve", ...args]);
    return state.resolved;
  },
  closeMerged: async (...args: unknown[]) => {
    state.calls.push(["closeMerged", ...args]);
    return 2;
  },
}));

const { router } = await import("./reports");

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
  state.rows = [];
  state.total = 0;
  state.live = null;
  state.snapshot = { text: "snap text", whole: false, where: "snap where", author: "snap author" };
  state.parsed = {};
  state.author = author;
  state.others = 0;
  state.open = 0;
  state.byType = {};
  state.byReason = {};
  state.found = null;
  state.dmRemoved = false;
  state.groupRemoved = false;
  state.pairs = [];
  state.dismissed = 0;
  state.resolved = 0;
  state.configured = [];
  state.pages = new Map();
  state.calls = [];
});

test("the report list uses the snapshot for context and applies every filter", async () => {
  state.rows = [report()];
  state.total = 1;
  state.live = { authorId: 9, link: "/shout/12", text: "live text changed", where: "a shout" };
  state.author = { ...author, suspended: false, dmMuted: true } as Viewer;
  state.others = 2;
  state.open = 5;
  state.byType = { shout: 1 };
  state.byReason = { spam: 1 };

  const response = await request("/api/admin/reports?status=closed&type=shout&reason=spam&limit=5&page=2");
  const body = (await response.json()) as { items: Record<string, unknown>[]; total: number };

  expect(response.status).toBe(200);
  expect(body.total).toBe(1);
  expect(body.items[0]).toMatchObject({
    id: 20,
    type: "shout",
    author: "author",
    authorSuspended: false,
    authorBanned: false,
    authorStaff: false,
    text: "snap text",
    editedSince: true,
    where: "a shout",
    link: "/shout/12",
    others: 2,
  });
  expect(body.items[0]!.threadId).toBeUndefined();
  expect(state.calls[0]).toEqual(["list", { status: "closed", type: "shout", reason: "spam" }, 5, 5]);
  expect(body).toMatchObject({ open: 5, byType: { shout: 1 }, byReason: { spam: 1 } });
});

test("a moderator sees a direct message report without its transcript link or dm details", async () => {
  state.user = moderator;
  state.actor = moderator;
  state.rows = [{ ...report(), targetType: "dm" }];
  state.live = { authorId: 9, link: "/messages/4", text: "hello", where: "a direct message", threadId: 4 };
  state.dmRemoved = true;

  const response = await request("/api/admin/reports");
  const body = (await response.json()) as { items: Record<string, unknown>[] };

  expect(body.items[0]!.link).toBeNull();
  expect(body.items[0]).toMatchObject({ threadId: 4, authorMuted: false, removed: true });
  expect(state.calls).toContainEqual(["dmRemoved", [12]]);
});

test("an admin sees the transcript link and a group report asks the group repo", async () => {
  state.rows = [{ ...report(), targetType: "group" }];
  state.live = { authorId: 9, link: "/groups/4", text: "hello", where: "a group", threadId: 4 };
  state.groupRemoved = true;

  const response = await request("/api/admin/reports");
  const body = (await response.json()) as { items: Record<string, unknown>[] };

  expect(body.items[0]!.link).toBe("/groups/4");
  expect(body.items[0]).toMatchObject({ threadId: 4, removed: true });
  expect(state.calls).toContainEqual(["groupRemoved", [12]]);
});

test("a report whose content is gone falls back to the snapshot and null link", async () => {
  state.rows = [report()];

  const response = await request("/api/admin/reports");
  const body = (await response.json()) as { items: Record<string, unknown>[] };

  expect(body.items[0]).toMatchObject({
    exists: false,
    author: "snap author",
    authorSuspended: false,
    text: "snap text",
    where: "snap where",
    link: null,
  });
  expect(body.items[0]!.removed).toBeUndefined();
});

test("the listening investigation uses the captured range and refuses invalid windows", async () => {
  state.found = { ...report(), reason: "listening", targetType: "user", targetId: 9, createdAt: 1_000_000 };
  state.parsed = { listening: { from: 950_000, to: 990_000 } };
  state.pairs = [{ a: 1 }];

  const response = await request("/api/admin/reports/20/listening");
  const body = (await response.json()) as Record<string, unknown>;

  expect(response.status).toBe(200);
  expect(body).toMatchObject({ captured: { from: 950_000, to: 990_000 }, from: 950_000, to: 990_000 });
  expect(state.calls).toContainEqual(["pairs", 9, 950_000, 990_000]);

  const invalid = await request("/api/admin/reports/20/listening?from=200&to=100");
  expect(invalid.status).toBe(400);
});

test("the listening investigation rejects other report kinds and missing reports", async () => {
  state.found = { ...report(), reason: "spam", targetType: "user" };
  expect((await request("/api/admin/reports/20/listening")).status).toBe(400);

  state.found = null;
  expect((await request("/api/admin/reports/99/listening")).status).toBe(404);
  expect(state.calls.some((call) => call[0] === "pairs")).toBe(false);
});

test("bulk closing requires ids and closes them as the acting moderator", async () => {
  state.user = moderator;
  state.actor = moderator;
  const empty = await request("/api/admin/reports/bulk", "POST", { ids: [] });
  expect(empty.status).toBe(400);
  expect(await empty.json()).toEqual({ error: "Pick at least one report" });
  expect(state.calls).toEqual([]);

  state.dismissed = 2;
  const response = await request("/api/admin/reports/bulk", "POST", {
    ids: [4, "5", "not-a-number"],
    note: "  duplicates  ",
  });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ closed: 2 });
  expect(state.calls).toEqual([["dismissAll", moderator, [4, 5], "duplicates"]]);
});

test("resolving a report applies the decision and returns the closed count", async () => {
  state.user = moderator;
  state.actor = moderator;
  state.found = { ...report(), status: "open" };
  state.resolved = 3;
  state.configured = [9];

  const response = await request("/api/admin/reports/20", "POST", { action: "remove", note: "spam" });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, closed: 3 });
  expect(state.calls).toContainEqual(["resolve", moderator, state.found, "remove", "spam", [9]]);
});

test("resolving validates the report state, action and existence", async () => {
  state.found = null;
  expect((await request("/api/admin/reports/99", "POST", { action: "dismiss" })).status).toBe(404);

  state.found = { ...report(), status: "open" };
  const unknown = await request("/api/admin/reports/20", "POST", { action: "explode" });
  expect(unknown.status).toBe(400);
  expect(await unknown.json()).toEqual({ error: "Unknown action" });

  state.found = { ...report(), status: "closed" };
  const closed = await request("/api/admin/reports/20", "POST", { action: "dismiss" });
  expect(closed.status).toBe(400);
  expect(await closed.json()).toEqual({ error: "That report is already resolved" });
  expect(state.calls.some((call) => call[0] === "resolve")).toBe(false);
});

const duplicateReport = () => ({ ...report(), targetType: "artist", targetId: 12, reason: "duplicate" });
const duplicateSnapshot = {
  text: "Glass Harbour",
  whole: true,
  where: "Glass Harbour",
  duplicateId: 13,
  duplicateName: "Old Name",
};

test("a duplicate report names the other artist, live or from its snapshot", async () => {
  state.rows = [duplicateReport()];
  state.snapshot = duplicateSnapshot;
  state.pages = new Map([["artist:13", { label: "Glass Harbor", link: "/music/Glass+Harbor" }]]);
  const live = await (await request("/api/admin/reports")).json();
  expect(live.items[0].duplicate).toEqual({ name: "Glass Harbor", link: "/music/Glass+Harbor" });

  state.pages = new Map();
  const gone = await (await request("/api/admin/reports")).json();
  expect(gone.items[0].duplicate).toEqual({ name: "Old Name", link: null });
});

test("merging a duplicate report merges the artists either way and closes reports on both", async () => {
  state.found = duplicateReport();
  state.snapshot = duplicateSnapshot;

  const kept = await request("/api/admin/reports/20", "POST", {
    action: "merge",
    keep: "duplicate",
    note: "same band",
  });
  expect(await kept.json()).toEqual({ ok: true, closed: 2 });
  expect(state.calls).toContainEqual(["merge", admin, "artist", 12, 13, "same band"]);
  expect(state.calls).toContainEqual(["closeMerged", admin.id, [12, 13], "same band"]);

  state.calls = [];
  await request("/api/admin/reports/20", "POST", { action: "merge", keep: "reported" });
  expect(state.calls).toContainEqual(["merge", admin, "artist", 13, 12, "From report #20"]);
});

test("only admins merge, and only from a duplicate report", async () => {
  state.found = report();
  state.snapshot = duplicateSnapshot;
  expect((await request("/api/admin/reports/20", "POST", { action: "merge" })).status).toBe(400);

  state.found = duplicateReport();
  state.user = moderator;
  state.actor = moderator;
  expect((await request("/api/admin/reports/20", "POST", { action: "merge" })).status).toBe(403);
  expect(state.calls.some((call) => call[0] === "merge")).toBe(false);
});

test("members cannot use the report queue", async () => {
  state.user = member;
  state.actor = member;

  expect((await request("/api/admin/reports")).status).toBe(403);
  expect((await request("/api/admin/reports/20/timeline")).status).toBe(403);
  expect((await request("/api/admin/reports/bulk", "POST", { ids: [1] })).status).toBe(403);
  expect(state.calls).toEqual([]);
});

test("the timeline requires reports.read and includes audits only for viewers allowed to read them", async () => {
  state.found = report();
  state.user = { ...moderator, access: { owner: false, roles: [], permissions: ["reports.read"] } };
  const path = "/api/admin/reports/20/timeline";
  const response = await request(path);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    events: [{ kind: "opened", at: 100, actor: "reporter", reason: "spam", note: "buy things" }],
  });
  expect(state.calls).toEqual([["timeline", 20, false]]);

  state.user.access!.permissions.push("audit.read");
  expect((await request(path)).status).toBe(200);
  expect(state.calls.at(-1)).toEqual(["timeline", 20, true]);

  state.user.access!.permissions = ["audit.read"];
  expect((await request(path)).status).toBe(403);
  expect(state.calls).toHaveLength(2);
});

test("the timeline returns 404 for invalid or missing IDs", async () => {
  expect((await request("/api/admin/reports/invalid/timeline")).status).toBe(404);
  expect((await request("/api/admin/reports/2147483648/timeline")).status).toBe(404);
  expect(state.calls).toEqual([]);
  expect((await request("/api/admin/reports/20/timeline")).status).toBe(404);
});
