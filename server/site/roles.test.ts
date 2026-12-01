import { afterEach, beforeEach, expect, mock, test } from "bun:test";

const state = {
  meta: "{}" as string | null,
  metaFails: false,
  claims: new Map<string, number>(),
  promoted: [] as number[][],
  calls: [] as string[],
};

mock.module("../../shared/log", () => ({
  logger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }),
}));

mock.module("./repo", () => ({
  metaValue: async (key: string) => {
    state.calls.push(`meta:${key}`);
    if (state.metaFails) throw new Error("meta unavailable");
    return state.meta;
  },
  claimAdmins: async (names: string[], conn?: unknown) => {
    state.calls.push(`claims:${names.join(",")}:${conn ? "conn" : "db"}`);
    return state.claims;
  },
  promote: async (ids: number[]) => {
    state.promoted.push(ids);
  },
  adminCount: async () => 0,
  clearAdminClaims: () => {},
  setRole: async () => {},
}));

const { configAdminClaims, configAdminIds, configAdmins, isAdmin, isStaff, roleOf, syncAdmins } = await import(
  "./roles"
);

const saved = process.env.ADMIN_USERS;

beforeEach(() => {
  state.meta = "{}";
  state.metaFails = false;
  state.claims = new Map();
  state.promoted = [];
  state.calls = [];
  delete process.env.ADMIN_USERS;
});

afterEach(() => {
  if (saved === undefined) delete process.env.ADMIN_USERS;
  else process.env.ADMIN_USERS = saved;
});

test("roles are derived from the admin flag, ban state and moderator role", () => {
  expect(roleOf(null)).toBe("user");
  expect(roleOf({ isAdmin: false, banned: false, role: "moderator" })).toBe("user");
  expect(roleOf({ isAdmin: true, banned: true, role: "admin" })).toBe("user");
  expect(roleOf({ isAdmin: true, banned: false, role: "moderator" })).toBe("moderator");
  expect(roleOf({ isAdmin: true, banned: false, role: "admin" })).toBe("admin");
  expect(roleOf({ isAdmin: true, banned: false, role: "user" })).toBe("admin");

  expect(isStaff({ isAdmin: true, banned: false, role: "moderator" })).toBe(true);
  expect(isStaff({ isAdmin: true, banned: false, role: "user" })).toBe(true);
  expect(isStaff({ isAdmin: false, banned: false, role: "moderator" })).toBe(false);
  expect(isStaff(null)).toBe(false);
  expect(isAdmin({ isAdmin: true, banned: false, role: "moderator" })).toBe(false);
  expect(isAdmin({ isAdmin: true, banned: false, role: "admin" })).toBe(true);
});

test("configured admins are trimmed, lowercased and include the import owner", async () => {
  process.env.ADMIN_USERS = " Ada , ,GRACE ";
  state.meta = JSON.stringify({ owner: "Owner" });

  expect(await configAdmins()).toEqual(["ada", "grace", "owner"]);
  expect(state.calls).toEqual(["meta:import"]);
});

test("RBAC administrator status does not imply ownership or override denied staff access", () => {
  const user = {
    isAdmin: true,
    banned: false,
    role: "admin",
    access: {
      owner: false,
      administrator: true,
      roles: [3],
      permissions: ["staff.access"] as import("../../shared/access").Permission[],
    },
  };
  expect(roleOf(user)).toBe("admin");
  expect(user.access.owner).toBe(false);
  expect(roleOf({ ...user, access: { ...user.access, permissions: [] } })).toBe("user");
  expect(roleOf({ ...user, access: { ...user.access, administrator: false } })).toBe("moderator");
});

test("a missing or unreadable import marker leaves the configured list alone", async () => {
  process.env.ADMIN_USERS = "ada";
  state.meta = null;
  expect(await configAdmins()).toEqual(["ada"]);

  state.metaFails = true;
  expect(await configAdmins()).toEqual(["ada"]);

  state.metaFails = false;
  state.meta = JSON.stringify({ owner: null });
  expect(await configAdmins()).toEqual(["ada"]);
});

test("claims and ids come from the claimed admin names", async () => {
  process.env.ADMIN_USERS = "ada,grace";
  state.claims = new Map([
    ["ada", 1],
    ["grace", 2],
  ]);

  expect(await configAdminClaims()).toEqual(state.claims);
  expect(await configAdminIds()).toEqual([1, 2]);
  expect(state.calls).toEqual(["meta:import", "claims:ada,grace:db", "meta:import", "claims:ada,grace:db"]);
});

test("syncing promotes every claimed admin id", async () => {
  process.env.ADMIN_USERS = "ada";
  state.claims = new Map([["ada", 9]]);

  await syncAdmins();

  expect(state.promoted).toEqual([[9]]);
});
