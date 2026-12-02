import { contributionLimit, PERMISSIONS, resolveAccess, type Access, type RoleImpact } from "../../shared/access";
import type { Conn } from "../db/client";
import { db } from "../db/client";
import { sql } from "drizzle-orm";
import type { AccessRole, PermissionOverride } from "../../shared/access";
import { roleImpactCandidates } from "./repo";

export async function roleImpact(
  id: number,
  before: AccessRole[],
  after: AccessRole[],
  conn: Conn
): Promise<RoleImpact> {
  const dependents = new Set([id]);
  for (const parent of dependents) {
    for (const role of before) if (role.inherits.includes(parent)) dependents.add(role.id);
  }

  const inheritingRoles = before
    .filter((r) => r.id !== id && dependents.has(r.id))
    .map(({ id, name }) => ({ id, name }));
  const oldRole = resolveAccess(before, [id], []);
  const newRole = resolveAccess(after, [id], []);
  const oldPermissions = oldRole.permissions;
  const newPermissions = newRole.permissions;
  const added = PERMISSIONS.filter((p) => newPermissions.includes(p) && !oldPermissions.includes(p));
  const removed = PERMISSIONS.filter((p) => oldPermissions.includes(p) && !newPermissions.includes(p));
  const impact = { added, removed, inheritingRoles, affectedUsers: 0 };
  if (
    !added.length &&
    !removed.length &&
    oldRole.limits?.tagLimit === newRole.limits?.tagLimit &&
    oldRole.limits?.imageLimit === newRole.limits?.imageLimit
  )
    return impact;

  const includesDefault = before.some((r) => r.system === "default" && dependents.has(r.id));
  const candidates = await roleImpactCandidates([...dependents], includesDefault, conn);
  for (const { assigned, overrides, count } of candidates) {
    const oldAccess = resolveAccess(before, assigned, overrides);
    const newAccess = resolveAccess(after, assigned, overrides);
    if (
      oldAccess.permissions.length !== newAccess.permissions.length ||
      oldAccess.permissions.some((p) => !newAccess.permissions.includes(p)) ||
      contributionLimit({ access: oldAccess }, "tagLimit") !== contributionLimit({ access: newAccess }, "tagLimit") ||
      contributionLimit({ access: oldAccess }, "imageLimit") !== contributionLimit({ access: newAccess }, "imageLimit")
    ) {
      impact.affectedUsers += count;
    }
  }
  return impact;
}

export async function accessFor(userId: number, conn?: Conn): Promise<Access> {
  const rows = await (conn ?? db).execute(sql`
    SELECT
      EXISTS(SELECT 1 FROM access_owners WHERE user_id = ${userId}) AS owner,
      COALESCE((SELECT json_agg(role_id) FROM access_user_roles WHERE user_id = ${userId}), '[]') AS assigned,
      COALESCE((SELECT json_agg(json_build_object('permission', permission, 'allow', allow))
        FROM access_user_permissions WHERE user_id = ${userId}), '[]') AS overrides,
      COALESCE((SELECT json_agg(json_build_object(
        'id', r.id, 'name', r.name, 'system', r.system,
        'tagLimit', r.tag_limit, 'imageLimit', r.image_limit,
        'permissions', COALESCE((SELECT json_agg(permission) FROM access_role_permissions WHERE role_id = r.id), '[]'),
        'inherits', COALESCE((SELECT json_agg(parent_id) FROM access_role_parents WHERE role_id = r.id), '[]')
      )) FROM access_roles r), '[]') AS roles
  `);
  const row = rows[0] as { owner: boolean; assigned: number[]; overrides: PermissionOverride[]; roles: AccessRole[] };
  return resolveAccess(row.roles, row.assigned, row.overrides, row.owner);
}

export async function mayListen(userId: number, conn: Conn = db): Promise<boolean> {
  const { permissionSql } = await import("./sql");
  const [row] = await conn.execute(
    sql`SELECT NOT banned AND ${permissionSql(sql`${userId}`, "listening.write")} AS allowed FROM users WHERE id = ${userId}`
  );
  return row?.allowed === true;
}

export async function targetRoles(ids: number[]): Promise<Map<number, "user" | "moderator" | "admin">> {
  if (!ids.length) return new Map();
  const { administratorSql, staffSql } = await import("./sql");
  const rows = await db.execute(sql`SELECT id, CASE
    WHEN banned OR NOT ${staffSql(sql`users.id`)} THEN 'user'
    WHEN ${administratorSql(sql`users.id`)} THEN 'admin'
    ELSE 'moderator' END AS role FROM users WHERE id IN (${sql.join(
      [...new Set(ids)].map((id) => sql`${id}`),
      sql`, `
    )})`);
  return new Map(rows.map((row) => [row.id as number, row.role as "user" | "moderator" | "admin"]));
}
