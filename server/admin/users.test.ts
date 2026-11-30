import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";

const admin = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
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
  realname: "Alice",
  email: "alice@example.com",
  emailVerifiedAt: null,
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
  imageId: null,
  country: "FR",
  about: "listener",
  registeredAt: 100,
  bannedAt: null,
  banReason: "",
  hideRecent: false,
  seenCountry: "FR",
  seenRegion: "IDF",
  seenAt: 200,
} as unknown as Viewer;

const state = {
  user: admin as Viewer | null,
  actor: admin as Viewer | null,
  target: alice as Viewer,
  users: [] as Record<string, unknown>[],
  userTotal: 0,
  summary: { counts: {} as Record<string, number>, lastLogin: 42 as number | null },
  seen: undefined as unknown,
  ips: [] as unknown[],
  shouts: [] as Record<string, unknown>[],
  notes: [] as Record<string, unknown>[],
  note: null as Record<string, unknown> | null,
  noteId: 11,
  configured: [] as number[],
  roleChanged: true,
  username: "alice",
  status: { available: true },
  held: [] as string[],
  revoked: 3,
  deletedStats: { scrobbles: 4, shouts: 2, journals: 1 },
  meUser: { id: 9, username: "alice" },
  cookie: "sid=test",
  calls: [] as unknown[][],
  audits: [] as unknown[][],
  disconnects: [] as number[],
  profiles: [] as number[],
  banEntry: null as Record<string, unknown> | null,
  deleteEntry: null as Record<string, unknown> | null,
};

mock.module("../jellyfin/service", () => ({
  forgetToken: () => {},
}));
mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: state.user, actor: state.actor }),
  impersonating: (user: Viewer | null, actor: Viewer | null) => !!user && !!actor && user.id !== actor.id,
  tokenOf: () => "",
  actAsCookie: () => state.cookie,
}));
mock.module("../site/roles", () => ({
  isStaff: (u: Viewer | null) => !!u && !u.banned && (u.isAdmin || u.role === "moderator"),
  isAdmin: (u: Viewer | null) => !!u && !u.banned && u.isAdmin && u.role !== "moderator",
  roleOf: (u: Viewer | null) =>
    !u || !u.isAdmin || u.banned ? "user" : u.role === "moderator" ? "moderator" : "admin",
  configAdminIds: async () => state.configured,
}));
mock.module("../site/audit", () => ({
  audit: async (...args: unknown[]) => {
    state.audits.push(args);
  },
  auditTx: async (...args: unknown[]) => {
    state.audits.push(args);
  },
}));
mock.module("../site/repo", () => ({
  changeRole: async (...args: unknown[]) => {
    state.calls.push(["changeRole", ...args]);
    return state.roleChanged;
  },
}));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
mock.module("../auth/ips", () => ({
  ipsOf: async (...args: unknown[]) => {
    state.calls.push(["ips", ...args]);
    return state.ips;
  },
}));
mock.module("../auth/service", () => ({
  me: async (...args: unknown[]) => {
    state.calls.push(["me", ...args]);
    return state.meUser;
  },
}));
mock.module("../realtime", () => ({
  disconnect: (id: number) => {
    state.disconnects.push(id);
  },
  listeningProfileChanged: (id: number) => {
    state.profiles.push(id);
  },
}));
mock.module("../users/service", () => ({
  requireUser: async (...args: unknown[]) => {
    state.calls.push(["requireUser", ...args]);
    return state.target;
  },
}));
mock.module("../users/appearance", () => ({
  userAppearance: (u: Viewer) => ({ accent: u.id === 9 ? "rose" : "blue" }),
}));
mock.module("../moderation/repo", () => ({
  pageOf: async (...args: unknown[]) => {
    state.calls.push(["page", ...args]);
    return { label: "Profile", link: "/user/alice" };
  },
  pagesOf: async (targets: { type: string; id: number }[]) =>
    new Map(targets.map((t) => [`${t.type}:${t.id}`, { label: "Profile", link: "/user/alice" }])),
}));
mock.module("../trust/service", () => ({
  setProbation: async (...args: unknown[]) => {
    state.calls.push(["setProbation", ...args]);
  },
  standing: async (...args: unknown[]) => {
    state.calls.push(["standing", ...args]);
    return {
      staff: false,
      probation: false,
      held: false,
      score: 10,
      needed: 5,
      eligibleAt: 0,
      checkedAt: null,
      clearedAt: null,
      clearedBy: null,
      points: [],
    };
  },
}));
mock.module("../account/usernames", () => ({
  usernameStatus: async (...args: unknown[]) => {
    state.calls.push(["usernameStatus", ...args]);
    return state.status;
  },
  heldUsernames: async (...args: unknown[]) => {
    state.calls.push(["held", ...args]);
    return state.held;
  },
  changeUsername: async (...args: unknown[]) => {
    state.calls.push(["changeUsername", ...args]);
    return { username: state.username };
  },
  manageUsernames: async (...args: unknown[]) => {
    state.calls.push(["manageUsernames", ...args]);
  },
}));
mock.module("./users.repo", () => ({
  listUsers: async (...args: unknown[]) => {
    state.calls.push(["listUsers", ...args]);
    return { rows: state.users, total: state.userTotal };
  },
  userSummary: async (...args: unknown[]) => {
    state.calls.push(["summary", ...args]);
    return state.summary;
  },
  lastScrobbleOf: async (...args: unknown[]) => {
    state.calls.push(["lastScrobble", ...args]);
    return 150;
  },
  reportsAgainst: async (...args: unknown[]) => {
    state.calls.push(["against", ...args]);
    return [{ id: 1 }];
  },
  reportsBy: async (...args: unknown[]) => {
    state.calls.push(["by", ...args]);
    return [{ id: 2 }];
  },
  recentShouts: async (...args: unknown[]) => {
    state.calls.push(["shouts", ...args]);
    return state.shouts;
  },
  userHistory: async (...args: unknown[]) => {
    state.calls.push(["history", ...args]);
    return [{ id: 3 }];
  },
  dmActivity: async (...args: unknown[]) => {
    state.calls.push(["dm", ...args]);
    return {
      muted: false,
      policy: "requests",
      threads: 1,
      startedDay: 1,
      startedWeek: 2,
      sent: 3,
      sentWeek: 4,
      openFlags: 0,
      openReports: 0,
    };
  },
  notesOn: async (...args: unknown[]) => {
    state.calls.push(["notes", ...args]);
    return state.notes;
  },
  setSuspended: async (...args: unknown[]) => {
    state.calls.push(["setSuspended", ...args]);
  },
  setBanned: async (...args: unknown[]) => {
    state.calls.push(["setBanned", ...args]);
    const entry = args[4] as Record<string, unknown>;
    state.banEntry = entry;
  },
  setVerified: async (...args: unknown[]) => {
    state.calls.push(["setVerified", ...args]);
  },
  revokeSessions: async (...args: unknown[]) => {
    state.calls.push(["revoke", ...args]);
    return state.revoked;
  },
  contentCounts: async (...args: unknown[]) => {
    state.calls.push(["counts", ...args]);
    return state.deletedStats;
  },
  deleteAccount: async (...args: unknown[]) => {
    state.calls.push(["deleteAccount", ...args]);
    state.deleteEntry = args[2] as Record<string, unknown>;
  },
  addNote: async (...args: unknown[]) => {
    state.calls.push(["addNote", ...args]);
    return state.noteId;
  },
  findNote: async (...args: unknown[]) => {
    state.calls.push(["findNote", ...args]);
    return state.note;
  },
  deleteNote: async (...args: unknown[]) => {
    state.calls.push(["deleteNote", ...args]);
  },
}));

const { router } = await import("./users");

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
  state.target = alice;
  state.users = [];
  state.userTotal = 0;
  state.summary = { counts: { scrobbles: 4 }, lastLogin: 42 };
  state.ips = [];
  state.shouts = [];
  state.notes = [];
  state.note = null;
  state.noteId = 11;
  state.configured = [];
  state.roleChanged = true;
  state.username = "alice";
  state.status = { available: true };
  state.held = [];
  state.revoked = 3;
  state.deletedStats = { scrobbles: 4, shouts: 2, journals: 1 };
  state.meUser = { id: 9, username: "alice" };
  state.cookie = "sid=test";
  state.calls = [];
  state.audits = [];
  state.disconnects = [];
  state.profiles = [];
  state.banEntry = null;
  state.deleteEntry = null;
});

test("staff can inspect and manage a username", async () => {
  state.status = { available: false };
  state.held = ["old-alice"];

  const status = await request("/api/admin/users/alice/username");
  expect(await status.json()).toEqual({ available: false, held: ["old-alice"] });

  const changed = await request("/api/admin/users/alice/username", "POST", {
    username: "  new-alice  ",
    note: "request",
  });
  expect(await changed.json()).toEqual({ username: "alice" });
  expect(state.calls).toContainEqual(["changeUsername", 9, admin, "  new-alice  ", false, true, "request"]);
  expect(state.profiles).toEqual([9]);

  await request("/api/admin/users/alice/username/release", "POST", { note: "freed" });
  expect(state.calls).toContainEqual(["manageUsernames", 9, admin, "release", "freed"]);

  await request("/api/admin/users/alice/username/cooldown", "POST", {});
  expect(state.calls).toContainEqual(["manageUsernames", 9, admin, "cooldown", ""]);
});

test("a configured admin's username cannot be changed by another admin", async () => {
  state.configured = [9];

  const response = await request("/api/admin/users/alice/username", "POST", { username: "new" });

  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({
    error: "alice is an admin by server configuration (ADMIN_USERS); change it there",
  });
  expect(state.calls.some((call) => call[0] === "changeUsername")).toBe(false);
});

test("the user list applies filters and hides email from moderators", async () => {
  state.user = moderator;
  state.actor = moderator;
  state.users = [
    {
      id: 9,
      username: "alice",
      realname: "Alice",
      imageId: null,
      email: null,
      unconfirmed: true,
      registeredAt: 100,
      role: "user",
      isAdmin: false,
      suspended: false,
      banned: false,
      probation: false,
      scrobbles: 4,
      openReports: 1,
      lastLogin: 42,
      links: ["spotify"],
    },
  ];
  state.userTotal = 1;

  const response = await request("/api/admin/users?filter=staff&sort=username&dir=asc&q=%20Ali%20&limit=5&page=2");
  const body = (await response.json()) as { items: Record<string, unknown>[]; total: number };

  expect(response.status).toBe(200);
  expect(body.total).toBe(1);
  expect(body.items[0]).toMatchObject({
    accent: "rose",
    id: 9,
    username: "alice",
    role: "user",
    unconfirmed: true,
    scrobbles: 4,
    openReports: 1,
    links: ["spotify"],
  });
  expect(body.items[0]!.email).toBeUndefined();
  expect(state.calls.find((call) => call[0] === "listUsers")).toEqual([
    "listUsers",
    { filter: "staff", sort: "username", ascending: true, pattern: "%ali%", searchEmail: false, limit: 5, offset: 5 },
  ]);
});

test("an admin's user search also matches email addresses", async () => {
  await request("/api/admin/users?q=example");

  expect((state.calls.find((call) => call[0] === "listUsers")![1] as { searchEmail: boolean }).searchEmail).toBe(true);
});

test("the user page includes private details for an admin and handles a missing shout page", async () => {
  state.shouts = [{ id: 5, body: "hi", targetType: "user", targetId: 9, createdAt: 300 }];
  state.summary = { counts: { scrobbles: 4, shouts: 1 }, lastLogin: 42 };
  state.notes = [{ id: 1, body: "watch", createdAt: 10, author: "admin" }];

  const response = await request("/api/admin/users/alice");
  const body = (await response.json()) as Record<string, any>;

  expect(response.status).toBe(200);
  expect(body.user).toMatchObject({
    id: 9,
    username: "alice",
    email: "alice@example.com",
    role: "user",
    placeholder: false,
    unconfirmed: true,
    configAdmin: false,
    self: false,
  });
  expect(body.seen).toEqual({ country: "FR", region: "IDF", at: 200 });
  expect(body.ips).toEqual([]);
  expect(body.counts).toEqual({ scrobbles: 4, shouts: 1 });
  expect(body.lastLogin).toBe(42);
  expect(body.recentShouts).toEqual([
    { id: 5, body: "hi", createdAt: 300, where: { label: "Profile", link: "/user/alice" } },
  ]);
  expect(body.lastScrobble).toBe(150);
  expect(body.dm).toMatchObject({ threads: 1, sent: 3 });
  expect(body.notes).toEqual([{ id: 1, body: "watch", createdAt: 10, author: "admin" }]);
});

test("a moderator's user page omits the private email, seen location and ips", async () => {
  state.user = moderator;
  state.actor = moderator;

  const response = await request("/api/admin/users/alice");
  const body = (await response.json()) as Record<string, unknown>;

  expect(response.status).toBe(200);
  expect((body.user as Record<string, unknown>).email).toBeUndefined();
  expect(body.seen).toBeUndefined();
  expect(body.ips).toBeUndefined();
  expect(state.calls.some((call) => call[0] === "ips")).toBe(false);
});

test("an admin can impersonate a visible account and receives a session cookie", async () => {
  const response = await request("/api/admin/users/alice/impersonate", "POST", { note: "support" });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ user: state.meUser });
  expect(response.headers.get("set-cookie")).toContain("sid=test");
  expect(state.audits[0]![1]).toMatchObject({ action: "user.impersonate", targetId: 9, note: "support" });
});

test("a banned account cannot be impersonated", async () => {
  state.target = { ...alice, banned: true } as Viewer;

  const response = await request("/api/admin/users/alice/impersonate", "POST", {});

  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "You can't act as a banned account" });
  expect(state.calls.some((call) => call[0] === "me")).toBe(false);
});

test("suspending and unsuspending a member is audited", async () => {
  const suspended = await request("/api/admin/users/alice/suspend", "POST", { suspended: true, note: "abuse" });
  expect(await suspended.json()).toEqual({ suspended: true });
  expect(state.calls).toContainEqual(["setSuspended", 9, true]);
  expect(state.audits[0]![1]).toMatchObject({ action: "user.suspend", targetId: 9, note: "abuse" });

  const released = await request("/api/admin/users/alice/suspend", "POST", { suspended: false });
  expect(await released.json()).toEqual({ suspended: false });
  expect(state.calls).toContainEqual(["setSuspended", 9, false]);
  expect(state.audits[1]![1]).toMatchObject({ action: "user.unsuspend" });
});

test("an account cannot suspend itself", async () => {
  state.target = admin;

  const response = await request("/api/admin/users/admin/suspend", "POST", { suspended: true });

  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "You can't suspend your own account" });
  expect(state.calls.some((call) => call[0] === "setSuspended")).toBe(false);
});

test("banning disconnects the account and records the reason", async () => {
  const response = await request("/api/admin/users/alice/ban", "POST", { banned: true, note: "spam" });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ banned: true });
  expect(state.disconnects).toEqual([9]);
  expect(state.profiles).toEqual([9]);
  expect(state.banEntry).toMatchObject({
    action: "user.ban",
    targetType: "user",
    targetId: 9,
    label: "alice",
    subjectId: 9,
    note: "spam",
  });
});

test("only admins can ban and a moderator cannot ban", async () => {
  state.user = moderator;
  state.actor = moderator;

  const response = await request("/api/admin/users/alice/ban", "POST", { banned: true });

  expect(response.status).toBe(403);
  expect(state.calls.some((call) => call[0] === "setBanned")).toBe(false);
});

test("probation refuses staff and otherwise records the decision", async () => {
  state.target = moderator;
  const staff = await request("/api/admin/users/moderator/probation", "POST", { probation: true });
  expect(staff.status).toBe(400);
  expect(await staff.json()).toEqual({ error: "Staff are never on probation" });

  state.target = alice;
  const response = await request("/api/admin/users/alice/probation", "POST", { probation: true });
  expect(await response.json()).toEqual({ probation: true });
  expect(state.calls).toContainEqual(["setProbation", alice, true, admin]);
  expect(state.audits[0]![1]).toMatchObject({ action: "user.probation" });
});

test("role changes validate the role and the last-admin guard", async () => {
  const unknown = await request("/api/admin/users/alice/role", "POST", { role: "owner" });
  expect(unknown.status).toBe(400);
  expect(await unknown.json()).toEqual({ error: "Unknown role" });

  state.roleChanged = false;
  const last = await request("/api/admin/users/alice/role", "POST", { role: "admin" });
  expect(last.status).toBe(400);
  expect(await last.json()).toEqual({ error: "That's the last admin; promote someone else first" });

  state.roleChanged = true;
  const changed = await request("/api/admin/users/alice/role", "POST", { role: "admin" });
  expect(await changed.json()).toEqual({ role: "admin" });
  const call = state.calls.find((c) => c[0] === "changeRole")!;
  expect(call.slice(1, 4)).toEqual([9, "user", "admin"]);
});

test("a banned account cannot be given a role and the same role is a no-op", async () => {
  state.target = { ...alice, banned: true } as Viewer;
  const banned = await request("/api/admin/users/alice/role", "POST", { role: "moderator" });
  expect(banned.status).toBe(400);
  expect(await banned.json()).toEqual({ error: "Lift the ban before giving this account a role" });

  state.target = { ...alice, role: "moderator", isAdmin: true } as Viewer;
  const same = await request("/api/admin/users/alice/role", "POST", { role: "moderator" });
  expect(await same.json()).toEqual({ role: "moderator" });
});

test("verifying an email skips verified accounts and rejects placeholders", async () => {
  state.target = { ...alice, emailVerifiedAt: 123 } as Viewer;
  const already = await request("/api/admin/users/alice/verify", "POST", {});
  expect(await already.json()).toEqual({ verifiedAt: 123 });
  expect(state.calls.some((call) => call[0] === "setVerified")).toBe(false);

  state.target = { ...alice, email: "import@" + "x.invalid" } as Viewer;
  const placeholder = await request("/api/admin/users/alice/verify", "POST", {});
  expect(placeholder.status).toBe(400);
  expect(await placeholder.json()).toEqual({
    error: "This account has a placeholder address from an import; it can't be confirmed",
  });

  state.target = alice;
  const response = await request("/api/admin/users/alice/verify", "POST", {});
  expect(await response.json()).toEqual({ verifiedAt: expect.any(Number) });
  expect(state.calls).toContainEqual(["setVerified", 9, expect.any(Number)]);
});

test("ending sessions revokes them and disconnects the account", async () => {
  const response = await request("/api/admin/users/alice/sessions", "POST", {});

  expect(await response.json()).toEqual({ revoked: 3 });
  expect(state.calls).toContainEqual(["revoke", 9]);
  expect(state.disconnects).toEqual([9]);
  expect(state.audits[0]![1]).toMatchObject({ action: "user.sessions", data: { revoked: 3 } });
});

test("deleting an account requires the exact username and records its content counts", async () => {
  const wrong = await request("/api/admin/users/alice/delete", "POST", { confirm: "Alice" });
  expect(wrong.status).toBe(400);
  expect(await wrong.json()).toEqual({ error: "Type alice exactly to confirm" });
  expect(state.calls.some((call) => call[0] === "deleteAccount")).toBe(false);

  const response = await request("/api/admin/users/alice/delete", "POST", {
    confirm: "alice",
    note: "requested",
  });
  expect(await response.json()).toEqual({ ok: true });
  expect(state.calls).toContainEqual(["counts", 9]);
  expect(state.deleteEntry).toMatchObject({
    action: "user.delete",
    targetId: 9,
    note: "requested",
    data: state.deletedStats,
  });
  expect(state.disconnects).toEqual([9]);
});

test("staff can add a note but not an empty one", async () => {
  const empty = await request("/api/admin/users/alice/notes", "POST", { body: "   " });
  expect(empty.status).toBe(400);
  expect(await empty.json()).toEqual({ error: "Write a note first" });

  const response = await request("/api/admin/users/alice/notes", "POST", { body: "  Watch this account  " });
  expect(await response.json()).toEqual({ id: 11 });
  expect(state.calls).toContainEqual(["addNote", 9, 1, "Watch this account"]);
  expect(state.audits[0]![1]).toMatchObject({ action: "note.add", targetId: 9, note: "Watch this account" });
});

test("notes can be deleted by their author or an admin, but not by other staff", async () => {
  state.note = { id: 7, userId: 9, authorId: 5, body: "private", username: "alice" };
  state.user = moderator;
  state.actor = moderator;

  const denied = await request("/api/admin/notes/7", "DELETE");
  expect(denied.status).toBe(403);
  expect(await denied.json()).toEqual({ error: "Only the note's author or an admin can delete it" });
  expect(state.calls.some((call) => call[0] === "deleteNote")).toBe(false);

  state.user = admin;
  state.actor = admin;
  const deleted = await request("/api/admin/notes/7", "DELETE");
  expect(await deleted.json()).toEqual({ ok: true });
  expect(state.calls).toContainEqual(["deleteNote", 7]);
  expect(state.audits[0]![1]).toMatchObject({ action: "note.delete", targetId: 9, label: "alice" });

  state.note = null;
  expect((await request("/api/admin/notes/99", "DELETE")).status).toBe(404);
});

test("members cannot use the staff user routes", async () => {
  state.user = member;
  state.actor = member;

  expect((await request("/api/admin/users")).status).toBe(403);
  expect((await request("/api/admin/users/alice")).status).toBe(403);
  expect(state.calls).toEqual([]);
});
