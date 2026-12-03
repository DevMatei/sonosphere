import { eq, sql } from "drizzle-orm";
import { db, type Conn } from "../db/client";
import {
  accessOwners,
  accessRoleParents,
  accessRolePermissions,
  accessRoles,
  accessUserPermissions,
  accessUserRoles,
  userLabels,
  users,
} from "../db/schema";
import { isPermission, type AccessRole, type PermissionOverride } from "../../shared/access";

export const badges = () =>
  db.select({ id: userLabels.id, text: userLabels.text }).from(userLabels).orderBy(userLabels.text);

export function roleMembers(role: Pick<AccessRole, "id" | "system">, limit: number, offset: number) {
  const query = db.select({ id: users.id, username: users.username }).from(users).$dynamic();
  if (role.system !== "default") {
    query.innerJoin(accessUserRoles, eq(accessUserRoles.userId, users.id)).where(eq(accessUserRoles.roleId, role.id));
  }
  return query.orderBy(users.usernameNorm, users.id).limit(limit).offset(offset);
}

export async function roles(conn: Conn = db): Promise<AccessRole[]> {
  const [rows, permissions, parents] = await Promise.all([
    conn.select().from(accessRoles).orderBy(accessRoles.id),
    conn.select().from(accessRolePermissions),
    conn.select().from(accessRoleParents),
  ]);
  return rows.map((role) => ({
    ...role,
    permissions: permissions
      .filter((p) => p.roleId === role.id)
      .map((p) => p.permission)
      .filter(isPermission),
    inherits: parents.filter((p) => p.roleId === role.id).map((p) => p.parentId),
  }));
}

export async function userAccess(userId: number, conn: Conn = db) {
  const [assigned, overrides, owners] = await Promise.all([
    conn.select().from(accessUserRoles).where(eq(accessUserRoles.userId, userId)),
    conn.select().from(accessUserPermissions).where(eq(accessUserPermissions.userId, userId)),
    conn.select().from(accessOwners).where(eq(accessOwners.userId, userId)),
  ]);
  return {
    roles: assigned.map((r) => r.roleId),
    overrides: overrides.filter((p): p is typeof p & PermissionOverride => isPermission(p.permission)),
    owner: owners.length > 0,
  };
}

export async function roleImpactCandidates(roleIds: number[], includesDefault: boolean, conn: Conn) {
  const candidates = includesDefault
    ? sql`SELECT id AS user_id FROM users`
    : sql`SELECT DISTINCT user_id FROM access_user_roles WHERE role_id IN (${sql.join(roleIds, sql`, `)})`;

  return conn.execute<{ assigned: number[]; overrides: PermissionOverride[]; count: number }>(sql`
    WITH candidates AS (${candidates}), access AS (
      SELECT
        COALESCE((SELECT jsonb_agg(role_id ORDER BY role_id)
          FROM access_user_roles WHERE user_id = c.user_id), '[]') AS assigned,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('permission', permission, 'allow', allow) ORDER BY permission)
          FROM access_user_permissions WHERE user_id = c.user_id), '[]') AS overrides
      FROM candidates c
      WHERE NOT EXISTS (SELECT 1 FROM access_owners WHERE user_id = c.user_id)
    )
    SELECT assigned, overrides, count(*)::int AS count FROM access GROUP BY assigned, overrides
  `);
}

export async function lock(conn: Conn) {
  await conn.execute(sql`SELECT pg_advisory_xact_lock(727005)`);
}
