import { eq, sql } from "drizzle-orm";
import { db, type Conn } from "../db/client";
import {
  accessOwners,
  accessRoleParents,
  accessRolePermissions,
  accessRoles,
  accessUserPermissions,
  accessUserRoles,
} from "../db/schema";
import { isPermission, type AccessRole, type PermissionOverride } from "../../shared/access";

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

export async function lock(conn: Conn) {
  await conn.execute(sql`SELECT pg_advisory_xact_lock(727005)`);
}
