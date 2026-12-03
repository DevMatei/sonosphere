import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { AccessOverview, RoleImpact, UserAccess } from "../../shared/access";

const url = process.env.ACCESS_TEST_DATABASE_URL;
let api: typeof import("../api").api;
let pg: typeof import("../db/client").pg;
let ownerId: number;
let memberId: number;
const ownerToken = "a".repeat(64);
const memberToken = "b".repeat(64);
let roleId: number;

async function call(
  path: string,
  body?: unknown,
  token = ownerToken,
  method = body ? "POST" : "GET",
  extraCookie = ""
) {
  return api.handle(
    new Request(`https://access.test/api${path}`, {
      method,
      headers: { Cookie: `sid=${token}${extraCookie}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
  );
}

describe.skipIf(!url)("RBAC with disposable PostgreSQL", () => {
  beforeAll(async () => {
    const target = new URL(url!);
    if (target.hostname !== "127.0.0.1" || target.pathname !== "/sonosphere_rbac_test")
      throw new Error("Use a disposable local sonosphere_rbac_test database");
    Object.assign(process.env, {
      DATABASE_URL: url!,
      VALKEY_URL: "",
      ADMIN_USERS: "",
      NODE_ENV: "production",
      SITE_URL: "https://access.test",
    });
    ({ pg } = await import("../db/client"));
    const [{ count }] = await pg`SELECT count(*)::integer AS count FROM users`;
    if (count) throw new Error("Start with an empty disposable database");
    const rows =
      await pg`INSERT INTO users (username, username_norm, email, password_hash, registered_at, is_admin, role)
      VALUES ('accessowner', 'accessowner', 'owner@access.test', '', 1, true, 'admin'),
      ('accessmember', 'accessmember', 'member@access.test', '', 1, false, 'user') RETURNING id, username`;
    ownerId = rows.find((r) => r.username === "accessowner")!.id;
    memberId = rows.find((r) => r.username === "accessmember")!.id;
    await pg`INSERT INTO access_owners (user_id) VALUES (${ownerId})`;
    const { createSession } = await import("../auth/repo");
    await createSession(ownerToken, ownerId);
    await createSession(memberToken, memberId);
    ({ api } = await import("../api"));
  });

  afterAll(async () => {
    await pg?.end();
  });

  test("migration assigns existing staff roles without granting protected ownership", async () => {
    const migration = await Bun.file(new URL("../db/migrations/0156_access_control.sql", import.meta.url)).text();
    const statement = migration.split("--> statement-breakpoint").at(-1)!;
    const rollback = new Error("fixture rollback");
    await expect(
      pg.begin(async (tx) => {
        await tx`DELETE FROM access_owners`;
        await tx`DELETE FROM access_user_roles`;
        await tx`UPDATE users SET is_admin = true, role = 'moderator' WHERE id = ${memberId}`;
        await tx.unsafe(statement);
        const owners = await tx`SELECT user_id FROM access_owners`;
        expect(owners).toHaveLength(0);
        const admins =
          await tx`SELECT r.system FROM access_user_roles ur JOIN access_roles r ON r.id = ur.role_id WHERE ur.user_id = ${ownerId}`;
        expect(admins[0].system).toBe("admin");
        const assignments =
          await tx`SELECT r.system FROM access_user_roles ur JOIN access_roles r ON r.id = ur.role_id WHERE ur.user_id = ${memberId}`;
        expect(assignments[0].system).toBe("moderator");
        throw rollback;
      })
    ).rejects.toBe(rollback);
  });

  test("migration seeds default and moderator permissions without moderator ban access", async () => {
    const response = await call("/admin/access");
    expect(response.status).toBe(200);
    const data: AccessOverview = await response.json();
    expect(data.roles.find((r) => r.system === "default")!.permissions).toContain("messages.send");
    expect(data.roles.find((r) => r.system === "moderator")!.permissions).not.toContain("users.ban");
    const admin = data.roles.find((r) => r.system === "admin")!;
    expect(admin.inherits).toEqual([data.roles.find((r) => r.system === "moderator")!.id]);
    expect(admin.permissions).toContain("tags.higherLimit");
    expect(admin.permissions).toContain("images.higherLimit");
  });

  test("members cannot manage access", async () => {
    expect((await call("/admin/access", undefined, memberToken)).status).toBe(403);
  });

  test("impersonation uses target permissions and cannot manage access", async () => {
    expect((await call("/admin/access", undefined, ownerToken, "GET", `; act_as=${memberId}`)).status).toBe(403);
    const overview: AccessOverview = await (await call("/admin/access")).json();
    const role = overview.roles.find((role) => role.system === "default")!;
    const preview = await call(
      `/admin/access/roles/${role.id}/preview`,
      role,
      ownerToken,
      "POST",
      `; act_as=${memberId}`
    );
    expect(preview.status).toBe(403);
    const response = await call("/me", undefined, ownerToken, "GET", `; act_as=${memberId}`);
    const { user } = await response.json();
    expect(user.id).toBe(memberId);
    expect(user.access.owner).toBe(false);
  });

  test("configured admins are added to the same persistent owner group", async () => {
    const { promote } = await import("../site/repo");
    await promote([memberId]);
    const rows = await pg`SELECT user_id FROM access_owners WHERE user_id = ${memberId}`;
    expect(rows).toHaveLength(1);
    await pg`DELETE FROM access_owners WHERE user_id = ${memberId}`;
    await pg`UPDATE users SET is_admin = false WHERE id = ${memberId}`;
  });

  test("owners can create roles, reject cycles, and assign multiple roles", async () => {
    const response = await call("/admin/access/roles", { name: "Access reviewer" });
    expect(response.status).toBe(200);
    roleId = (await response.json()).id;
    expect(
      (
        await call(
          `/admin/access/roles/${roleId}`,
          { name: "Access reviewer", permissions: ["staff.access", "users.read", "access.manage"], inherits: [] },
          ownerToken,
          "PATCH"
        )
      ).status
    ).toBe(200);
    expect(
      (
        await call(
          `/admin/access/roles/${roleId}`,
          { name: "Access reviewer", permissions: [], inherits: [roleId] },
          ownerToken,
          "PATCH"
        )
      ).status
    ).toBe(400);
    expect(
      (await call("/admin/access/users/accessmember", { roles: [roleId], overrides: [] }, ownerToken, "PATCH")).status
    ).toBe(200);
    expect((await call("/admin/access", undefined, memberToken)).status).toBe(200);
    const members = await call(`/admin/access/roles/${roleId}/members?limit=1`, undefined, memberToken);
    expect(members.status).toBe(200);
    expect(await members.json()).toEqual({
      items: [{ id: memberId, username: "accessmember" }],
      hasMore: false,
    });
    const list = await call("/admin/users?filter=staff", undefined, memberToken);
    expect(list.status).toBe(200);
    expect((await list.json()).items.some((u: { username: string }) => u.username === "accessmember")).toBe(true);
    expect((await call("/admin/users/accessmember", undefined, memberToken)).status).toBe(200);
  });

  test("delegates cannot grant themselves missing permissions or remove owners", async () => {
    const escalated = await call(
      "/admin/access/users/accessmember",
      { roles: [roleId], overrides: [{ permission: "users.ban", allow: true }] },
      memberToken,
      "PATCH"
    );
    expect(escalated.status).toBe(403);
    expect(
      (await call("/admin/access/users/accessowner", { roles: [], overrides: [] }, memberToken, "PATCH")).status
    ).toBe(400);
    expect((await call("/admin/users/accessmember/role", { role: "admin" }, memberToken)).status).toBe(404);
    expect(
      (
        await call(
          `/admin/access/roles/${roleId}`,
          {
            name: "Access reviewer",
            permissions: ["staff.access", "users.read", "access.manage", "users.ban"],
            inherits: [],
          },
          memberToken,
          "PATCH"
        )
      ).status
    ).toBe(403);
  });

  test("delegates can add default inheritance without holding every default permission", async () => {
    const created = await call("/admin/access/roles", { name: "Trusted" }, memberToken);
    expect(created.status).toBe(200);
    const { id } = await created.json();
    try {
      await pg`INSERT INTO access_user_permissions (user_id, permission, allow) VALUES (${memberId}, 'messages.send', false)`;
      const path = `/admin/access/roles/${id}`;
      const overview: AccessOverview = await (await call("/admin/access")).json();
      const defaultRole = overview.roles.find((role) => role.system === "default")!;
      const draft = { name: "Trusted", permissions: ["users.read"], inherits: [defaultRole.id] };
      expect((await call(`${path}/preview`, draft, memberToken)).status).toBe(200);
      expect((await call(path, draft, memberToken, "PATCH")).status).toBe(200);
      const withoutInheritance = { ...draft, inherits: [] };
      expect((await call(path, withoutInheritance, memberToken, "PATCH")).status).toBe(200);
      const elevated = { ...withoutInheritance, permissions: ["tags.higherLimit", "images.higherLimit"] };
      const blocked = await call(path, elevated, memberToken, "PATCH");
      expect(blocked.status).toBe(403);
      expect(await blocked.text()).toContain("tags.higherLimit, images.higherLimit");
      expect((await call(path, elevated, ownerToken, "PATCH")).status).toBe(200);
    } finally {
      await pg`DELETE FROM access_user_permissions WHERE user_id = ${memberId} AND permission = 'messages.send'`;
      await pg`DELETE FROM access_roles WHERE id = ${id}`;
    }
  });

  test("role previews use effective access without saving and enforce edit permissions", async () => {
    const path = `/admin/access/roles/${roleId}/preview`;
    const draft = { name: "Access reviewer", permissions: ["users.ban"], inherits: [] };
    expect((await call(path, draft, memberToken)).status).toBe(403);
    expect((await call(path, { ...draft, inherits: [roleId] })).status).toBe(400);

    const child = await call("/admin/access/roles", { name: "Senior reviewer" });
    const { id } = await child.json();
    await pg`INSERT INTO access_role_parents (role_id, parent_id) VALUES (${id}, ${roleId})`;
    await pg`INSERT INTO access_user_roles (user_id, role_id) VALUES (${memberId}, ${id})`;
    try {
      const response = await call(path, draft);
      expect(response.status).toBe(200);
      const impact: RoleImpact = await response.json();
      expect(impact).toEqual({
        added: ["users.ban"],
        removed: ["staff.access", "users.read", "access.manage"],
        affectedUsers: 1,
        inheritingRoles: [{ id, name: "Senior reviewer" }],
      });
      const user: UserAccess = await (await call("/admin/access/users/accessmember")).json();
      expect(user.effective).toContain("access.manage");
      expect(user.effective).not.toContain("users.ban");

      const defaultRole = ((await (await call("/admin/access")).json()) as AccessOverview).roles.find(
        (role) => role.system === "default"
      )!;
      const defaultPath = `/admin/access/roles/${defaultRole.id}/preview`;
      const defaultEdit = { ...defaultRole, permissions: defaultRole.permissions.filter((p) => p !== "messages.send") };
      expect((await call(defaultPath, defaultEdit, memberToken)).status).toBe(403);
      expect((await (await call(defaultPath, defaultEdit)).json()).affectedUsers).toBe(1);
      await pg`INSERT INTO access_user_permissions (user_id, permission, allow) VALUES (${memberId}, 'messages.send', true)`;
      expect((await (await call(defaultPath, defaultEdit)).json()).affectedUsers).toBe(0);
    } finally {
      await pg`DELETE FROM access_user_permissions WHERE user_id = ${memberId} AND permission = 'messages.send'`;
      await pg`DELETE FROM access_roles WHERE id = ${id}`;
    }
  });

  test("owners can edit contribution limits and preview who is affected", async () => {
    const path = `/admin/access/roles/${roleId}`;
    const overview: AccessOverview = await (await call("/admin/access")).json();
    const role = overview.roles.find(({ id }) => id === roleId)!;
    const draft = { ...role, permissions: [...role.permissions, "tags.higherLimit"], tagLimit: 350 };
    expect((await call(path, { ...draft, tagLimit: 3001 }, ownerToken, "PATCH")).status).toBe(400);
    expect((await call(path, { ...role, tagLimit: 350 }, memberToken, "PATCH")).status).toBe(403);
    try {
      expect((await call(path, draft, ownerToken, "PATCH")).status).toBe(200);
      const { accessFor } = await import("./service");
      expect((await accessFor(memberId)).limits?.tagLimit).toBe(350);
      const preview = await call(`${path}/preview`, { ...draft, tagLimit: 3000 });
      expect((await preview.json()).affectedUsers).toBe(1);
      expect((await accessFor(memberId)).limits?.tagLimit).toBe(350);
    } finally {
      await call(path, role, ownerToken, "PATCH");
    }
  });

  test("role badges appear publicly without becoming manual assignments", async () => {
    const [{ id }] =
      await pg`INSERT INTO user_labels (text, icon, color) VALUES ('Staff fixture', 'medal', '#123456') RETURNING id`;
    const path = `/admin/access/roles/${roleId}`;
    const overview: AccessOverview = await (await call("/admin/access")).json();
    const role = overview.roles.find(({ id }) => id === roleId)!;
    try {
      expect((await call(path, { ...role, badgeId: id }, memberToken, "PATCH")).status).toBe(403);
      expect((await call(path, { ...role, badgeId: id }, ownerToken, "PATCH")).status).toBe(200);
      expect((await (await call("/user-labels")).json()).users.accessmember).toContain(id);
      expect((await (await call("/admin/user-labels")).json()).users.accessmember).toBeUndefined();
      expect((await call(path, { ...role, badgeId: null }, ownerToken, "PATCH")).status).toBe(200);
      expect((await (await call("/user-labels")).json()).users.accessmember ?? []).not.toContain(id);
      const builtIn = overview.roles.find((r) => r.system === "admin")!;
      const builtInPath = `/admin/access/roles/${builtIn.id}`;
      await pg`INSERT INTO access_user_permissions (user_id, permission, allow) VALUES (${memberId}, 'labels.manage', true)`;
      expect((await call(builtInPath, { ...builtIn, badgeId: id }, memberToken, "PATCH")).status).toBe(200);
      expect((await call(builtInPath, { ...builtIn, badgeId: null, inherits: [] }, memberToken, "PATCH")).status).toBe(
        403
      );
    } finally {
      await pg`DELETE FROM access_user_permissions WHERE user_id = ${memberId} AND permission = 'labels.manage'`;
      await pg`DELETE FROM user_labels WHERE id = ${id}`;
    }
  });

  test("denials override roles immediately and revocations affect existing sessions", async () => {
    expect(
      (
        await call(
          "/admin/access/users/accessmember",
          { roles: [roleId], overrides: [{ permission: "shouts.publish", allow: false }] },
          ownerToken,
          "PATCH"
        )
      ).status
    ).toBe(200);
    const denied = await call("/shouts", {}, memberToken);
    expect(denied.status).toBe(403);
    const response = await call("/admin/access/users/accessmember");
    const access: UserAccess = await response.json();
    expect(access.effective).not.toContain("shouts.publish");
    expect(
      (await call("/admin/access/users/accessmember", { roles: [], overrides: [] }, ownerToken, "PATCH")).status
    ).toBe(200);
    expect((await call("/admin/access", undefined, memberToken)).status).toBe(403);
  });

  test("deleting a role cleans assignments and inheritance; built-ins remain protected", async () => {
    expect((await call(`/admin/access/roles/${roleId}`, undefined, ownerToken, "DELETE")).status).toBe(200);
    const data: AccessOverview = await (await call("/admin/access")).json();
    expect(data.roles.some((r) => r.id === roleId)).toBe(false);
    expect((await call(`/admin/access/roles/${data.roles[0].id}`, undefined, ownerToken, "DELETE")).status).toBe(400);
    const [{ count }] = await pg`SELECT count(*)::integer AS count FROM audit_log WHERE action LIKE 'access.%'`;
    expect(count).toBeGreaterThan(3);
  });

  test("non-owner administrators retain admin identity but obey permission denials and role removal", async () => {
    const data: AccessOverview = await (await call("/admin/access")).json();
    const admin = data.roles.find((r) => r.system === "admin")!;
    expect(
      (
        await call(
          "/admin/access/users/accessmember",
          {
            roles: [admin.id],
            overrides: [
              { permission: "users.suspend", allow: false },
              { permission: "content.manage", allow: false },
            ],
          },
          ownerToken,
          "PATCH"
        )
      ).status
    ).toBe(200);
    const { user } = await (await call("/me", undefined, memberToken)).json();
    expect(user.role).toBe("admin");
    expect(user.access.owner).toBe(false);
    expect((await call("/admin/access", undefined, memberToken)).status).toBe(200);
    expect((await call("/mod/suspend", { username: "accessowner" }, memberToken)).status).toBe(403);
    expect((await call("/admin/users/accessowner/suspend", {}, memberToken)).status).toBe(403);
    await call("/admin/access/users/accessmember", { roles: [], overrides: [] }, ownerToken, "PATCH");
    await pg`UPDATE users SET is_admin = true, role = 'admin' WHERE id = ${memberId}`;
    expect((await call("/mod/suspend", { username: "accessowner" }, memberToken)).status).toBe(403);
  });

  test("SQL permission predicates agree with runtime access for grants, inheritance and denials", async () => {
    const { sql } = await import("drizzle-orm");
    const { db } = await import("../db/client");
    const { permissionSql } = await import("./sql");
    const { accessFor } = await import("./service");
    const access = await accessFor(memberId);
    for (const permission of ["staff.access", "messages.send", "users.ban"] as const) {
      const [row] = await db.execute(sql`SELECT ${permissionSql(sql`${memberId}`, permission)} AS allowed`);
      expect(row.allowed).toBe(access.permissions.includes(permission));
    }
  });

  test("background listening submissions obey revocation without an HTTP session", async () => {
    await call(
      "/admin/access/users/accessmember",
      {
        roles: [],
        overrides: [{ permission: "listening.write", allow: false }],
      },
      ownerToken,
      "PATCH"
    );
    const { scrobbleMany, setNowPlaying, importLoved } = await import("../listening/service");
    const input = { artist: "Denied artist", track: "Denied track", timestamp: Math.floor(Date.now() / 1000) };
    expect((await scrobbleMany(memberId, [input], "spotify"))[0].accepted).toBe(false);
    expect(await setNowPlaying(memberId, input)).toBeNull();
    expect(await importLoved(memberId, [input])).toBe(0);
    const [{ count }] = await pg`SELECT count(*)::integer AS count FROM scrobbles WHERE user_id = ${memberId}`;
    expect(count).toBe(0);
  });

  test("concurrent inheritance edits serialize and cannot create an indirect cycle", async () => {
    const first = await (await call("/admin/access/roles", { name: "Concurrent first" })).json();
    const second = await (await call("/admin/access/roles", { name: "Concurrent second" })).json();
    const responses = await Promise.all([
      call(
        `/admin/access/roles/${first.id}`,
        { name: first.name, permissions: [], inherits: [second.id] },
        ownerToken,
        "PATCH"
      ),
      call(
        `/admin/access/roles/${second.id}`,
        { name: second.name, permissions: [], inherits: [first.id] },
        ownerToken,
        "PATCH"
      ),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(
      (
        await call(
          "/admin/access/users/accessmember",
          {
            roles: [first.id, second.id],
            overrides: [{ permission: "users.read", allow: true }],
          },
          ownerToken,
          "PATCH"
        )
      ).status
    ).toBe(200);
    const assigned: UserAccess = await (await call("/admin/access/users/accessmember")).json();
    expect(assigned.roles.sort()).toEqual([first.id, second.id].sort());
    expect(assigned.effective).toContain("users.read");
    expect((await call(`/admin/access/roles/${first.id}`, undefined, ownerToken, "DELETE")).status).toBe(200);
    const after: UserAccess = await (await call("/admin/access/users/accessmember")).json();
    expect(after.roles).toEqual([second.id]);
    const data: AccessOverview = await (await call("/admin/access")).json();
    expect(data.roles.some((r) => r.inherits.includes(first.id))).toBe(false);
  });

  test("permission resolution stays one database query per viewer", async () => {
    const { accessFor } = await import("./service");
    let statements = 0;
    const previous = pg.options.debug;
    pg.options.debug = () => {
      statements++;
    };
    const start = performance.now();
    try {
      for (let i = 0; i < 25; i++) await accessFor(memberId);
    } finally {
      pg.options.debug = previous;
    }
    expect(statements).toBe(25);
    console.info(`RBAC resolution: ${statements} queries, ${(performance.now() - start).toFixed(0)} ms for 25 viewers`);
  });
});
