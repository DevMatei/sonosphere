import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";

const member = {
  id: 7,
  username: "member",
  emailVerifiedAt: 1,
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
} as Viewer;

const state = {
  user: member as Viewer | null,
  target: { id: 9, username: "target" } as { id: number; username: string } | null,
  wait: 0,
  blocked: [{ id: 9, username: "target" }],
  calls: [] as string[],
};

mock.module("../db/client", () => ({
  db: {},
  transact: async <T>(fn: (tx: object) => Promise<T>): Promise<T> => fn({}),
}));
mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: state.user, actor: state.user }),
  impersonating: (user: Viewer | null, actor: Viewer | null) => !!user && !!actor && user.id !== actor.id,
  tokenOf: () => "",
}));
mock.module("../site/roles", () => ({
  isStaff: (u: Viewer | null) => !!u && !u.banned && (u.isAdmin || u.role === "moderator"),
  isAdmin: (u: Viewer | null) => !!u && !u.banned && u.isAdmin,
}));
mock.module("../site/audit", () => ({ audit: async () => {} }));
mock.module("../realtime", () => ({
  followingListeningChanged: (...ids: number[]) => state.calls.push(`listening:${ids.join(":")}`),
}));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => state.wait,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
mock.module("../users/service", () => ({
  requireUser: async (name: string | null) => {
    if (!state.target || name !== state.target.username) fail(404, "userNotFound");
    return state.target;
  },
}));
mock.module("./repo", () => ({
  blockedBy: async (userId: number) => {
    state.calls.push(`list:${userId}`);
    return state.blocked;
  },
  block: async (blockerId: number, blockedId: number) => {
    state.calls.push(`block:${blockerId}:${blockedId}`);
  },
  unblock: async (blockerId: number, blockedId: number) => {
    state.calls.push(`unblock:${blockerId}:${blockedId}`);
  },
}));

const { fail } = await import("../http");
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
  state.target = { id: 9, username: "target" };
  state.wait = 0;
  state.blocked = [{ id: 9, username: "target" }];
  state.calls = [];
});

test("the block list requires a signed-in viewer", async () => {
  state.user = null;
  const response = await request("/api/blocks");
  expect(response.status).toBe(401);
  expect(state.calls).toEqual([]);
});

test("the block list belongs to the viewer", async () => {
  const response = await request("/api/blocks");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ items: [{ id: 9, username: "target" }] });
  expect(state.calls).toEqual(["list:7"]);
});

test("posting a username blocks that person", async () => {
  const response = await request("/api/block", "POST", { username: "target" });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ blocked: true });
  expect(state.calls).toEqual(["block:7:9", "listening:7:9"]);
});

test("block false unblocks the same person", async () => {
  const response = await request("/api/block", "POST", { username: "target", block: false });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ blocked: false });
  expect(state.calls).toEqual(["unblock:7:9", "listening:7:9"]);
});

test("a non-boolean block value still blocks", async () => {
  const response = await request("/api/block", "POST", { username: "target", block: "no" });
  expect(response.status).toBe(200);
  expect(state.calls).toEqual(["block:7:9", "listening:7:9"]);
});

test("blocking yourself is refused", async () => {
  state.target = { id: 7, username: "member" };
  const response = await request("/api/block", "POST", { username: "member" });
  expect(response.status).toBe(400);
  expect(state.calls).toEqual([]);
});

test("an unknown or non-text username is a missing user", async () => {
  for (const body of [{ username: "nobody" }, { username: 42 }, {}]) {
    state.calls = [];
    const response = await request("/api/block", "POST", body);
    expect(response.status).toBe(404);
    expect(state.calls).toEqual([]);
  }
});

test("the per-user block throttle is reported", async () => {
  state.wait = 12;
  const response = await request("/api/block", "POST", { username: "target" });
  expect(response.status).toBe(429);
  expect(response.headers.get("Retry-After")).toBe("12");
  expect(state.calls).toEqual([]);
});
