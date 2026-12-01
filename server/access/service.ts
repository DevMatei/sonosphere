import { resolveAccess, type Access } from "../../shared/access";
import type { Conn } from "../db/client";
import { db } from "../db/client";
import { sql } from "drizzle-orm";
import type { AccessRole, PermissionOverride } from "../../shared/access";

export async function accessFor(userId: number, conn?: Conn): Promise<Access> {
  const rows = await (conn ?? db).execute(sql`
    SELECT
      EXISTS(SELECT 1 FROM access_owners WHERE user_id = ${userId}) AS owner,
      COALESCE((SELECT json_agg(role_id) FROM access_user_roles WHERE user_id = ${userId}), '[]') AS assigned,
      COALESCE((SELECT json_agg(json_build_object('permission', permission, 'allow', allow))
        FROM access_user_permissions WHERE user_id = ${userId}), '[]') AS overrides,
      COALESCE((SELECT json_agg(json_build_object(
        'id', r.id, 'name', r.name, 'system', r.system,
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
