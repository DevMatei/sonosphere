import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";
import type { Settings } from "../site/settings";

const moderator = {
  id: 7,
  username: "moderator",
  banned: false,
  suspended: false,
  role: "moderator",
  isAdmin: true,
} as Viewer;
const admin = { ...moderator, id: 1, username: "admin", role: "admin" } as Viewer;

const initial = (): Settings => ({
  registrationsOpen: true,
  announcement: "Welcome",
  announcementTone: "info",
  announcementId: 10,
  maxShoutLength: 500,
});

const state = {
  user: admin as Viewer | null,
  actor: admin as Viewer | null,
  settings: initial(),
  saved: [] as Partial<Settings>[],
  audits: [] as { actor: unknown; entry: Record<string, unknown> }[],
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
  audit: async (actor: unknown, entry: Record<string, unknown>) => {
    state.audits.push({ actor, entry });
  },
}));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
mock.module("../site/settings", () => ({
  settings: async () => ({ ...state.settings }),
  saveSettings: async (patch: Partial<Settings>) => {
    state.saved.push(patch);
    state.settings = { ...state.settings, ...patch };
  },
}));

const { router } = await import("./settings");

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
  state.settings = initial();
  state.saved = [];
  state.audits = [];
});

test("an admin can read the site settings", async () => {
  const response = await request("/api/admin/settings");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(initial());
});

test("a moderator cannot change site settings", async () => {
  state.user = moderator;
  state.actor = moderator;

  const response = await request("/api/admin/settings", "POST", { announcement: "Hello" });

  expect(response.status).toBe(403);
  expect(state.saved).toEqual([]);
});

test("an unchanged submission saves nothing and writes no audit entry", async () => {
  const response = await request("/api/admin/settings", "POST", {
    registrationsOpen: true,
    announcement: "Welcome",
    announcementTone: "info",
    maxShoutLength: 500,
  });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(initial());
  expect(state.saved).toEqual([]);
  expect(state.audits).toEqual([]);
});

test("a new announcement is normalised, gets a fresh id and is audited", async () => {
  const response = await request("/api/admin/settings", "POST", {
    announcement: "  New\n\t announcement  ",
    announcementTone: "warning",
    note: "  Campaign launch  ",
  });

  expect(response.status).toBe(200);
  const saved = state.saved[0]!;
  expect(saved.announcement).toBe("New announcement");
  expect(saved.announcementTone).toBe("warning");
  expect(saved.announcementId).toEqual(expect.any(Number));
  expect(state.audits).toHaveLength(1);
  expect(state.audits[0]!.actor).toBe(admin);
  expect(state.audits[0]!.entry).toMatchObject({
    action: "settings.update",
    targetType: "site",
    label: "announcement, announcementTone",
    note: "Campaign launch",
    data: {
      announcement: { from: "Welcome", to: "New announcement" },
      announcementTone: { from: "info", to: "warning" },
    },
  });
});

test("only the documented tone values are kept", async () => {
  state.settings.announcementTone = "warning";

  await request("/api/admin/settings", "POST", { announcementTone: "loud" });

  expect(state.saved[0]!.announcementTone).toBe("info");
  expect(state.audits[0]!.entry.label).toBe("announcementTone");
});

test("the maximum shout length must stay between 50 and 1000", async () => {
  for (const value of [49, 1001, "long"]) {
    const response = await request("/api/admin/settings", "POST", { maxShoutLength: value });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Wall post length must be between 50 and 1000 characters" });
  }
  expect(state.saved).toEqual([]);
  expect(state.audits).toEqual([]);
});

test("a fractional shout length is rounded before it is stored", async () => {
  await request("/api/admin/settings", "POST", { maxShoutLength: 700.6 });

  expect(state.saved[0]!.maxShoutLength).toBe(701);
  expect(state.audits[0]!.entry.data).toEqual({ maxShoutLength: { from: 500, to: 701 } });
});
