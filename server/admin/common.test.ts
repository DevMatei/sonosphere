import { expect, mock, test } from "bun:test";
import type { Viewer } from "../http";

const state = { configured: [] as number[] };

mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: null, actor: null }),
  impersonating: () => false,
  tokenOf: () => "",
}));
mock.module("../site/roles", () => ({
  isStaff: (u: Viewer | null) => !!u && !u.banned && (u.isAdmin || u.role === "moderator"),
  isAdmin: (u: Viewer | null) => !!u && !u.banned && u.isAdmin && u.role !== "moderator",
  configAdminIds: async () => state.configured,
}));
mock.module("../site/audit", () => ({ audit: async () => {} }));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));

const { HttpError } = await import("../http");
const { canAct, checkCanAct, idList, note, paging } = await import("./common");

const account = (over: Partial<Viewer> = {}): Viewer =>
  ({
    id: 2,
    username: "target",
    banned: false,
    suspended: false,
    isAdmin: false,
    role: "user",
    ...over,
  }) as Viewer;
const admin = account({ id: 1, username: "admin", isAdmin: true, role: "admin" });
const moderator = account({ id: 3, username: "mod", isAdmin: true, role: "moderator" });

function failure(fn: () => unknown): InstanceType<typeof HttpError> {
  try {
    fn();
  } catch (error) {
    if (error instanceof HttpError) return error;
    throw error;
  }
  throw new Error("expected a failure");
}

test("note trims the text and caps it at a thousand characters", () => {
  expect(note({ body: { note: "  keep this  " } } as never)).toBe("keep this");
  expect(note({ body: {} } as never)).toBe("");
  expect(note({ body: { note: "x".repeat(1200) } } as never)).toHaveLength(1000);
});

test("paging defaults to 25 rows and never asks for more than 100", () => {
  expect(paging(new URLSearchParams())).toEqual({ limit: 25, page: 1, offset: 0 });
  expect(paging(new URLSearchParams("limit=1000&page=3"))).toEqual({ limit: 100, page: 3, offset: 200 });
  expect(paging(new URLSearchParams("limit=-5&page=0"))).toEqual({ limit: 1, page: 1, offset: 0 });
});

test("idList keeps finite numbers, drops the rest and obeys the cap", () => {
  expect(idList([1, "2", 3, Number.NaN], 10)).toEqual([1, 2, 3]);
  expect(idList(["x", null], 10)).toEqual([0]);
  expect(idList([1, 2, 3], 2)).toEqual([1, 2]);
  expect(idList("not-an-array", 3)).toEqual([]);
});

test("an account cannot act on itself", () => {
  const error = failure(() => checkCanAct(admin, admin, "suspend", []));
  expect(error.status).toBe(400);
  expect(error.key).toBe("cantSuspendOwnAccount");
});

test("only admins can act on staff accounts", () => {
  const error = failure(() => checkCanAct(moderator, admin, "ban", []));
  expect(error.status).toBe(403);
  expect(error.key).toBe("onlyAdminsActStaffAccounts");
});

test("a configured admin cannot be changed, except by ending their sessions", () => {
  const error = failure(() => checkCanAct(admin, account({ id: 9 }), "ban", [9]));
  expect(error.status).toBe(400);
  expect(error.key).toBe("configuredAdmin");
  expect(error.params).toEqual({ username: "target" });

  expect(() => checkCanAct(admin, account({ id: 9 }), "sessions", [9])).not.toThrow();
});

test("staff accounts must be demoted before other actions", () => {
  const error = failure(() => checkCanAct(admin, moderator, "ban", []));
  expect(error.status).toBe(400);
  expect(error.key).toBe("demoteStaffFirst");

  expect(() => checkCanAct(admin, moderator, "role", [])).not.toThrow();
  expect(() => checkCanAct(admin, account(), "ban", [])).not.toThrow();
});

test("canAct loads the configured admins before applying the rules", async () => {
  state.configured = [2];
  await expect(canAct(admin, account(), "suspend")).rejects.toMatchObject({ key: "configuredAdmin" });

  state.configured = [];
  await expect(canAct(admin, account(), "suspend")).resolves.toBeUndefined();
});
