import { expect, test } from "bun:test";
import { allows, explainAccess, hasRoleCycle, resolveAccess, type AccessRole } from "./access";
import { memberPermission } from "./access-policy";

const roles: AccessRole[] = [
  { id: 1, name: "Default", system: "default", permissions: ["shouts.publish"], inherits: [] },
  { id: 2, name: "Moderator", system: null, permissions: ["users.suspend"], inherits: [] },
  { id: 3, name: "Admin", system: null, permissions: ["settings.manage"], inherits: [2] },
];

test("default permissions apply without an assigned role", () => {
  expect(resolveAccess(roles, [], []).permissions).toEqual(["shouts.publish"]);
});

test("roles inherit transitively and combine with direct grants", () => {
  expect(resolveAccess(roles, [3], [{ permission: "users.ban", allow: true }]).permissions).toEqual([
    "shouts.publish",
    "settings.manage",
    "users.suspend",
    "users.ban",
  ]);
});

test("direct denials override every inherited grant", () => {
  expect(resolveAccess(roles, [2, 3], [{ permission: "users.suspend", allow: false }]).permissions).toEqual([
    "shouts.publish",
    "settings.manage",
  ]);
});

test("explanations retain role sources when a user override wins", () => {
  const overrides = [
    { permission: "users.suspend", allow: false },
    { permission: "users.ban", allow: true },
  ] as const;
  const decisions = explainAccess(roles, [2, 3], [...overrides]);
  expect(decisions.find((row) => row.permission === "users.suspend")).toMatchObject({
    allowed: false,
    override: false,
    grants: [
      { kind: "assigned", path: [roles[1]] },
      { kind: "assigned", path: [roles[2], roles[1]] },
    ],
  });
  expect(decisions.find((row) => row.permission === "shouts.publish")).toMatchObject({
    allowed: true,
    grants: [{ kind: "default", path: [roles[0]] }],
  });
  expect(decisions.find((row) => row.permission === "users.ban")).toMatchObject({
    allowed: true,
    override: true,
    grants: [],
  });
  expect(decisions.find((row) => row.permission === "access.manage")).toMatchObject({ allowed: false, grants: [] });
  const owner = explainAccess(roles, [], [...overrides], true);
  expect(owner.every((row) => row.owner && row.allowed)).toBe(true);
});

test("owners bypass denials but ordinary access never implies ownership", () => {
  expect(resolveAccess(roles, [], [{ permission: "users.ban", allow: false }], true).permissions).toContain(
    "users.ban"
  );
  expect(resolveAccess(roles, [3], []).owner).toBe(false);
});

test("cycles are rejected and resolving malformed cycles still terminates", () => {
  const cyclic = roles.map((role) => (role.id === 2 ? { ...role, inherits: [3] } : role));
  expect(hasRoleCycle(roles)).toBe(false);
  expect(hasRoleCycle(cyclic)).toBe(true);
  expect(hasRoleCycle([{ ...roles[0], inherits: [1] }])).toBe(true);
  expect(resolveAccess(cyclic, [3], []).permissions).toContain("users.suspend");
});

test("member write permissions leave reads and account security available", () => {
  expect(memberPermission("GET", "/api/journal/1")).toBeUndefined();
  expect(memberPermission("POST", "/api/me/password")).toBeUndefined();
  expect(memberPermission("POST", "/api/journal")).toBe("journals.publish");
  expect(memberPermission("POST", "/api/dm/send")).toBe("messages.send");
  expect(memberPermission("POST", "/api/dm/group/9/send")).toBe("messages.send");
  expect(memberPermission("POST", "/api/dm/thread/9/read")).toBeUndefined();
});

test("legacy admin flags cannot override resolved permission denials", () => {
  const account = { isAdmin: true, role: "admin", access: { owner: false, roles: [], permissions: [] } };
  expect(allows(account, "users.suspend")).toBe(false);
  expect(allows(account, "content.manage")).toBe(false);
  expect(allows({ ...account, banned: true, access: { ...account.access, owner: true } }, "content.manage")).toBe(
    false
  );
});
