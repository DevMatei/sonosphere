import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";
import type { AppInfo } from "../../shared/apps";
import { digest } from "../util";

const member = {
  id: 7,
  username: "member",
  emailVerifiedAt: 1,
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
} as Viewer;
const admin = { ...member, id: 1, username: "admin", role: "admin", isAdmin: true } as Viewer;
const sessionId = digest("session-key");

const state = {
  user: member as Viewer | null,
  actor: member as Viewer | null,
  app: null as AppInfo | null,
  approved: false,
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
mock.module("../auth/turnstile", () => ({ checkTurnstile: async () => {} }));
mock.module("../compat/repo", () => ({
  createSession: async (token: string, appId: number, userId: number, label: string) => {
    state.calls.push(`session:${digest(token)}:${appId}:${userId}:${label}`);
  },
}));
mock.module("../presence/service", () => ({
  connectFromApp: async (userId: number, token: string) => {
    state.calls.push(`presence:${userId}:${token}`);
    return "https://discord.com/oauth2/authorize?state=presence";
  },
}));
mock.module("./repo", () => ({
  appsOf: async (userId: number) => {
    state.calls.push(`apps:${userId}`);
    return [{ id: 3, apiKey: "api-key", secret: "app-secret" }];
  },
  sessionsOf: async (userId: number) => {
    state.calls.push(`sessions:${userId}`);
    return [{ key: "session-key" }];
  },
  createApp: async (app: { userId: number }) => {
    state.calls.push(`create:${app.userId}`);
  },
  setCallback: async (id: number, userId: number, callbackUrl: string) => {
    state.calls.push(`callback:${id}:${userId}:${callbackUrl}`);
  },
  deleteApp: async (id: number, userId: number) => {
    state.calls.push(`delete:${id}:${userId}`);
  },
  revokeSession: async (key: string, userId: number) => {
    state.calls.push(`revoke:${key}:${userId}`);
  },
  labelSession: async (key: string, userId: number, label: string) => {
    state.calls.push(`label:${key}:${userId}:${label}`);
    return key === sessionId && userId === member.id;
  },
  appByKey: async (apiKey: string) => {
    state.calls.push(`lookup:${apiKey}`);
    return state.app;
  },
  approveToken: async (token: string, apiKey: string, userId: number) => {
    state.calls.push(`approve:${token}:${apiKey}:${userId}`);
    return state.approved;
  },
  appIdByKey: async () => 3,
  createApprovedToken: async (token: string, appId: number, userId: number) => {
    state.calls.push(`token:${token}:${appId}:${userId}`);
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

function authorize(cb?: string) {
  return request("/api/apps/authorize", "POST", { api_key: "app-key", cb });
}

beforeEach(() => {
  state.user = member;
  state.actor = admin;
  state.app = null;
  state.approved = false;
  state.calls = [];
});

const protectedRoutes = [
  { method: "GET", path: "/api/apps" },
  { method: "POST", path: "/api/apps", body: { name: "App", callbackUrl: "https://example.com/callback" } },
  { method: "PATCH", path: "/api/apps/3", body: { callbackUrl: "https://example.com/callback" } },
  { method: "DELETE", path: "/api/apps/3" },
  { method: "POST", path: "/api/apps/revoke", body: { key: "session-key" } },
  { method: "PATCH", path: "/api/apps/sessions/label", body: { key: sessionId, label: "Phone" } },
  { method: "POST", path: "/api/apps/authorize", body: { api_key: "app-key" } },
  { method: "POST", path: "/api/apps/listen-token" },
  { method: "POST", path: "/api/apps/relay-token" },
] as const;

for (const route of protectedRoutes) {
  test(`${route.method} ${route.path} rejects impersonated credential access`, async () => {
    const response = await request(route.path, route.method, "body" in route ? route.body : undefined);
    expect(response.status).toBe(403);
    expect(state.calls).toEqual([]);
  });
}

test("the account owner can list application credentials and sessions", async () => {
  state.actor = member;
  const response = await request("/api/apps");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    items: [{ id: 3, apiKey: "api-key", secret: "app-secret" }],
    sessions: [{ key: "session-key" }],
  });
  expect(state.calls).toEqual(["apps:7", "sessions:7"]);
});

test("the owner can set and clear a session label", async () => {
  state.actor = member;
  for (const label of [" Phone ", ""]) {
    const response = await request("/api/apps/sessions/label", "PATCH", { key: sessionId, label });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ label: label.trim() });
  }
  expect(state.calls).toEqual([`label:${sessionId}:7:Phone`, `label:${sessionId}:7:`]);
});

test("session label changes reject secrets and invalid labels", async () => {
  state.actor = member;
  const path = "/api/apps/sessions/label";
  expect((await request(path, "PATCH", { key: "session-key", label: "Phone" })).status).toBe(404);
  expect((await request(path, "PATCH", { key: sessionId, label: true })).status).toBe(400);
  expect((await request(path, "PATCH", { key: sessionId, label: "a".repeat(61) })).status).toBe(400);
  expect(state.calls).toEqual([]);
});

for (const kind of ["listen", "relay"]) {
  test(`the owner can create a labeled ${kind} token`, async () => {
    state.actor = member;
    const response = await request(`/api/apps/${kind}-token`, "POST", { label: " Phone " });
    expect(response.status).toBe(200);
    const { token } = await response.json();
    expect(token).toBeString();
    expect(state.calls).toEqual([`session:${digest(token)}:3:7:Phone`]);
  });
}

test("the account owner can delete an app and revoke its session", async () => {
  state.actor = member;
  expect((await request("/api/apps/3", "DELETE")).status).toBe(200);
  expect((await request("/api/apps/revoke", "POST", { key: "session-key" })).status).toBe(200);
  expect(state.calls).toEqual(["delete:3:7", "revoke:session-key:7"]);
});

test("native authorization rejects a different custom scheme", async () => {
  state.actor = member;
  state.app = { name: "App", description: "", owner: "member", callbackUrl: "legitimate://callback" };
  const response = await authorize("attacker://callback");
  expect(response.status).toBe(400);
  expect(state.calls).toEqual(["lookup:app-key"]);
});

test("native authorization accepts the registered scheme, authority, and path", async () => {
  state.actor = member;
  state.app = { name: "App", description: "", owner: "member", callbackUrl: "legitimate://callback" };
  for (const cb of ["legitimate://callback", "legitimate://callback?source=web"]) {
    const response = await authorize(cb);
    expect(response.status).toBe(200);
    const result = (await response.json()) as { token: string; redirect: string };
    expect(result.token).toHaveLength(32);
    expect(result.redirect).toStartWith(`${cb}${cb.includes("?") ? "&" : "?"}token=`);
  }
});

test("authorization rejects Android intent callbacks", async () => {
  state.actor = member;
  state.app = { name: "App", description: "", owner: "member", callbackUrl: "legitimate://callback" };
  const response = await authorize("intent://callback/#Intent;scheme=legitimate;package=com.attacker;end");
  expect(response.status).toBe(400);
  expect(state.calls).toEqual(["lookup:app-key"]);
});

test("native authorization rejects a different authority or path", async () => {
  state.actor = member;
  state.app = { name: "App", description: "", owner: "member", callbackUrl: "legitimate://callback" };
  for (const cb of ["legitimate://other/callback", "legitimate://callback/other"]) {
    const response = await authorize(cb);
    expect(response.status).toBe(400);
  }
});

test("native authorization rejects malformed authorities", async () => {
  state.actor = member;
  state.app = { name: "App", description: "", owner: "member", callbackUrl: "legitimate://callback" };
  for (const cb of [
    "legitimate:///callback",
    "legitimate://",
    "legitimate://[callback",
    "legitimate://callback:bad",
    "legitimate://user@callback",
  ]) {
    const response = await authorize(cb);
    expect(response.status).toBe(400);
  }
});

test("HTTP authorization keeps same-origin callback behavior", async () => {
  state.actor = member;
  state.app = { name: "App", description: "", owner: "member", callbackUrl: "https://example.com/callback" };
  const response = await authorize("https://example.com/other?source=web");
  expect(response.status).toBe(200);
  const result = (await response.json()) as { redirect: string };
  expect(result.redirect).toStartWith("https://example.com/other?source=web&token=");
  expect((await authorize("https://other.example/callback")).status).toBe(400);
});

test("authorization puts the token before a callback fragment", async () => {
  state.actor = member;
  for (const [callbackUrl, cb] of [
    ["legitimate://callback", "legitimate://callback?source=web&token=old#fragment"],
    ["https://example.com/callback", "https://example.com/other?source=web&token=old#fragment"],
  ]) {
    state.app = { name: "App", description: "", owner: "member", callbackUrl };
    const response = await authorize(cb);
    expect(response.status).toBe(200);
    const result = (await response.json()) as { token: string; redirect: string };
    const target = new URL(result.redirect);
    expect(target.searchParams.get("source")).toBe("web");
    expect(target.searchParams.get("token")).toBe(result.token);
    expect(target.hash).toBe("#fragment");
  }
});

test("HTTP authorization rejects malformed authorities", async () => {
  state.actor = member;
  state.app = { name: "App", description: "", owner: "member", callbackUrl: "https://example.com/callback" };
  for (const cb of ["https://", "https://[callback"]) {
    expect((await authorize(cb)).status).toBe(400);
  }
});

test("a malformed registered callback cannot authorize a supplied callback", async () => {
  state.actor = member;
  for (const callbackUrl of ["legitimate:///callback", "legitimate://[callback", "legitimate://user@callback"]) {
    state.app = { name: "App", description: "", owner: "member", callbackUrl };
    expect((await authorize("legitimate://callback")).status).toBe(400);
  }
});

test("a valid registered callback is used when cb is omitted", async () => {
  state.actor = member;
  state.app = { name: "App", description: "", owner: "member", callbackUrl: "legitimate://callback" };
  const response = await authorize();
  expect(response.status).toBe(200);
  const result = (await response.json()) as { token: string; redirect: string };
  const target = new URL(result.redirect);
  expect(target.searchParams.get("token")).toBe(result.token);
});

test.each([true, false])("desktop authorization follows the repository approval result (%s)", async (approved) => {
  state.actor = member;
  state.app = { name: "App", description: "", owner: "member", callbackUrl: "" };
  state.approved = approved;
  const response = await request("/api/apps/authorize", "POST", { api_key: "app-key", token: "desktop-token" });
  expect(response.status).toBe(approved ? 200 : 404);
  if (approved) expect(await response.json()).toEqual({ token: "desktop-token", redirect: null });
  expect(state.calls).toEqual(["lookup:app-key", "approve:desktop-token:app-key:7"]);
});

test("bot consent starts Discord only after approving the app token", async () => {
  state.actor = member;
  state.app = { name: "App", description: "", owner: "member", callbackUrl: "" };
  const form = { api_key: "app-key", token: "desktop-token", discordPresence: true };
  expect((await request("/api/apps/authorize", "POST", form)).status).toBe(404);
  expect(state.calls).not.toContain("presence:7:desktop-token");

  state.calls = [];
  state.approved = true;
  const response = await request("/api/apps/authorize", "POST", form);
  expect(await response.json()).toEqual({
    token: "desktop-token",
    redirect: "https://discord.com/oauth2/authorize?state=presence",
  });
  expect(state.calls).toEqual(["lookup:app-key", "approve:desktop-token:app-key:7", "presence:7:desktop-token"]);
});

test("a malformed stored fallback is rejected before approving a token", async () => {
  state.actor = member;
  for (const callbackUrl of [
    "legitimate:///callback",
    "legitimate://[callback",
    "intent://callback/#Intent;scheme=legitimate;package=com.attacker;end",
  ]) {
    state.app = { name: "App", description: "", owner: "member", callbackUrl };
    state.calls = [];
    const response = await authorize();
    expect(response.status).toBe(400);
    expect(state.calls).toEqual(["lookup:app-key"]);
  }
});
