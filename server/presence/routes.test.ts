import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";

const member = {
  id: 7,
  username: "member",
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
} as Viewer;
const admin = { ...member, id: 1, username: "admin", role: "admin", isAdmin: true } as Viewer;

const state = {
  user: member as Viewer | null,
  actor: member as Viewer | null,
  calls: [] as string[],
};

mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: state.user, actor: state.actor }),
  impersonating: (user: Viewer | null, actor: Viewer | null) => !!user && !!actor && user.id !== actor.id,
  tokenOf: () => "",
}));
mock.module("../site/roles", () => ({
  isStaff: (u: Viewer | null) => !!u && !u.banned && (u.isAdmin || u.role === "moderator"),
  isAdmin: (u: Viewer | null) => !!u && !u.banned && u.isAdmin,
}));
mock.module("../site/audit", () => ({ audit: async () => {} }));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
mock.module("./service", () => ({
  enabled: () => true,
  linkedDiscord: async () => true,
  connectUrl: async () => "https://discord.test/authorize",
  finishConnect: async (userId: number | null) => {
    state.calls.push(`finish:${userId}`);
    return userId === null ? "expired" : "connected";
  },
  status: async () => ({ enabled: true }),
  updateSettings: async () => ({ enabled: true }),
  disconnect: async () => {},
}));

const { router } = await import("./routes");

function request(path: string) {
  return router.handle(new Request(`https://sonosphere.test${path}`));
}

beforeEach(() => {
  state.user = member;
  state.actor = admin;
  state.calls = [];
});

test("the presence callback rejects an impersonated session before consuming provider state", async () => {
  const response = await request("/api/discord/presence/callback?state=state&code=code");
  expect(response.status).toBe(403);
  expect(state.calls).toEqual([]);
});

test("the account owner can finish the presence callback", async () => {
  state.actor = member;
  const response = await request("/api/discord/presence/callback?state=state&code=code");
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("/settings/applications?presence=connected");
  expect(state.calls).toEqual(["finish:7"]);
});

test("an anonymous presence callback keeps the existing expired outcome", async () => {
  state.user = null;
  state.actor = null;
  const response = await request("/api/discord/presence/callback?state=state&code=code");
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("/settings/applications?presence=expired");
  expect(state.calls).toEqual(["finish:null"]);
});
