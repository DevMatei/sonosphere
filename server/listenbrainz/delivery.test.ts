import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";

const admin = {
  id: 1,
  username: "staff",
  banned: false,
  access: { owner: false, permissions: ["staff.access", "database.manage"], roles: [] },
} as unknown as Viewer;
const member = {
  id: 2,
  username: "member",
  banned: false,
  access: { owner: false, permissions: [], roles: [] },
} as unknown as Viewer;
let user: Viewer | null;
let actor: Viewer | null;
let wait: number;
const status = mock(async (_id: number) => ({ queued: 1, retrying: 2, quarantined: 3 }));
const list = mock(async (limit: number, _offset: number) => ({ items: [], total: 0, limit }));
const retry = mock(async (_id: number, attempts: number, _staff: Viewer) => attempts === 8);

mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user, actor }),
  impersonating: (viewer: Viewer, real: Viewer | null) => !!real && viewer.id !== real.id,
  tokenOf: () => "",
}));
mock.module("../site/roles", () => ({
  isStaff: (viewer: Viewer) => !!viewer.access?.permissions.includes("staff.access"),
  isAdmin: () => false,
}));
mock.module("../site/audit", () => ({ audit: async () => {} }));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => wait,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
mock.module("./mirrors", () => ({ relayDelivery: status, quarantinedMirrors: list, retryRelayMirror: retry }));

const { router } = await import("./delivery");
const delivery = "/api/apps/relay-delivery";
const quarantine = "/api/admin/relay-mirrors";
const request = (path: string, body?: object) =>
  router.handle(
    new Request(`https://sonosphere.test${path}`, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    })
  );

beforeEach(() => {
  user = actor = member;
  wait = 0;
  status.mockClear();
  list.mockClear();
  retry.mockClear();
});

test("delivery status is scoped to the signed-in account", async () => {
  expect(await (await request(`${delivery}?userId=1`)).json()).toEqual({ queued: 1, retrying: 2, quarantined: 3 });
  expect(status).toHaveBeenCalledWith(member.id);
  actor = admin;
  expect((await request(delivery)).status).toBe(403);
  user = actor = null;
  expect((await request(delivery)).status).toBe(401);
});

test("quarantine routes check staff permission and block impersonation", async () => {
  expect((await request(quarantine)).status).toBe(403);
  expect((await request(`${quarantine}/4/retry`, { attempts: 8 })).status).toBe(403);
  user = actor = { ...member, access: { owner: false, roles: [], permissions: ["database.manage"] } };
  expect((await request(quarantine)).status).toBe(403);
  user = actor = { ...member, access: { owner: false, roles: [], permissions: ["staff.access"] } };
  expect((await request(quarantine)).status).toBe(403);
  user = admin;
  expect((await request(quarantine)).status).toBe(403);
  expect((await request(`${quarantine}/4/retry`, { attempts: 8 })).status).toBe(403);
  expect(list).not.toHaveBeenCalled();
  expect(retry).not.toHaveBeenCalled();
  actor = admin;
  expect((await request(`${quarantine}?limit=200&page=2`)).status).toBe(200);
  expect(list).toHaveBeenCalledWith(100, 100);
});

test("retry validates the batch version, rate-limits writes, and reports stale batches", async () => {
  user = actor = admin;
  expect((await request(`${quarantine}/0/retry`, { attempts: 8 })).status).toBe(404);
  expect((await request(`${quarantine}/4/retry`, { attempts: "8" })).status).toBe(400);
  wait = 10;
  expect((await request(`${quarantine}/4/retry`, { attempts: 8 })).status).toBe(429);
  expect(retry).not.toHaveBeenCalled();
  wait = 0;
  expect((await request(`${quarantine}/4/retry`, { attempts: 8 })).status).toBe(200);
  expect(retry).toHaveBeenCalledWith(4, 8, admin);
  expect((await request(`${quarantine}/4/retry`, { attempts: 7 })).status).toBe(409);
});
