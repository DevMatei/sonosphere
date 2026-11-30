import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";
import type { DiscordStatus } from "../../shared/discord";

const member = {
  id: 7,
  username: "member",
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
} as Viewer;

const state = {
  user: member as Viewer | null,
  actor: member as Viewer | null,
  status: { enabled: false } as DiscordStatus,
  toggled: [] as string[],
  allowed: true,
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
  attempt: async () => state.allowed,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
mock.module("./service", () => ({
  status: async (userId: number) => {
    state.toggled.push(`status:${userId}`);
    return state.status;
  },
  toggle: async (userId: number, on: boolean) => {
    state.toggled.push(`toggle:${userId}:${on}`);
    return state.status;
  },
}));

const { router } = await import("./routes");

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
  state.user = member;
  state.actor = member;
  state.status = { enabled: true, linked: true, inServer: true, on: true, lastPlayAt: 123 };
  state.toggled = [];
  state.allowed = true;
});

test("a signed-in member reads their Discord status", async () => {
  const response = await request("/api/discord");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(state.status);
  expect(state.toggled).toEqual(["status:7"]);
});

test("a member turns Discord presence logging on and off", async () => {
  const on = await request("/api/discord", "POST", { on: true });
  expect(on.status).toBe(200);
  expect(await on.json()).toEqual(state.status);

  await request("/api/discord", "POST", { on: false });
  await request("/api/discord", "POST", { on: "yes" });
  await request("/api/discord", "POST", {});

  expect(state.toggled).toEqual(["toggle:7:true", "toggle:7:false", "toggle:7:false", "toggle:7:false"]);
});

test("an anonymous request is refused before Discord state is read", async () => {
  state.user = null;
  state.actor = null;

  const response = await request("/api/discord");

  expect(response.status).toBe(401);
  expect(state.toggled).toEqual([]);
});

test("the toggle is rate limited with the shared message", async () => {
  state.allowed = false;

  const response = await request("/api/discord", "POST", { on: true });

  expect(response.status).toBe(429);
  expect(state.toggled).toEqual([]);
});
