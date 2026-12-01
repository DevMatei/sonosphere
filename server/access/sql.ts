import { sql, type SQL } from "drizzle-orm";
import type { Permission } from "../../shared/access";

export function permissionSql(userId: SQL, permission: Permission): SQL<boolean> {
  return sql<boolean>`EXISTS (
    WITH RECURSIVE inherited(id) AS (
      SELECT id FROM access_roles WHERE system = 'default'
      UNION
      SELECT parent_id FROM access_role_parents JOIN inherited ON role_id = inherited.id
    ), assigned(id) AS (
      SELECT role_id FROM access_user_roles WHERE user_id = ${userId}
      UNION
      SELECT parent_id FROM access_role_parents JOIN assigned ON role_id = assigned.id
    )
    SELECT 1 WHERE EXISTS (SELECT 1 FROM access_owners WHERE user_id = ${userId})
      OR (
        NOT EXISTS (SELECT 1 FROM access_user_permissions WHERE user_id = ${userId}
          AND permission = ${permission} AND NOT allow)
        AND (
          EXISTS (SELECT 1 FROM access_user_permissions WHERE user_id = ${userId}
            AND permission = ${permission} AND allow)
          OR EXISTS (SELECT 1 FROM access_role_permissions WHERE permission = ${permission}
            AND role_id IN (SELECT id FROM inherited UNION SELECT id FROM assigned))
        )
      )
  )`;
}

export const staffSql = (userId: SQL) => permissionSql(userId, "staff.access");

export function administratorSql(userId: SQL): SQL<boolean> {
  return sql<boolean>`EXISTS (
    WITH RECURSIVE assigned(id) AS (
      SELECT role_id FROM access_user_roles WHERE user_id = ${userId}
      UNION
      SELECT parent_id FROM access_role_parents JOIN assigned ON role_id = assigned.id
    ) SELECT 1 FROM access_roles WHERE system = 'admin' AND id IN (SELECT id FROM assigned)
    UNION ALL SELECT 1 FROM access_owners WHERE user_id = ${userId}
  )`;
}
