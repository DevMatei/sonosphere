import { eq } from "drizzle-orm";
import {
  allows,
  CONTRIBUTION_LIMITS,
  type ContributionLimit,
  PERMISSIONS,
  hasRoleCycle,
  isPermission,
  resolveAccess,
  rolePermissions,
  type AccessOverview,
  type Permission,
  type PermissionOverride,
  type RoleImpact,
  type RoleMembers,
  type UserAccess,
} from "../../shared/access";
import { transact } from "../db/client";
import {
  accessRoles,
  accessRolePermissions,
  accessRoleParents,
  accessUserRoles,
  accessUserPermissions,
  userLabels,
} from "../db/schema";
import { bad, fail, missing, paging, Router, type Viewer } from "../http";
import { owner, permitted } from "../guards";
import { auditTx } from "../site/audit";
import { findByName } from "../users/repo";
import { accessFor, roleImpact } from "./service";
import * as repo from "./repo";
import { directoryChanged } from "../users/labels";

async function currentManager(actor: Viewer, tx: Parameters<typeof repo.lock>[0]) {
  actor.access = await accessFor(actor.id, tx);
  if (actor.banned || (!actor.access.owner && !actor.access.permissions.includes("access.manage")))
    fail(403, "permissionDenied");
}

export const router = new Router();

function manager(c: Parameters<typeof owner>[0]) {
  owner(c);
  return permitted(c, "access.manage");
}

function ids(value: unknown): number[] {
  if (!Array.isArray(value) || value.length > 100 || value.some((id) => !Number.isSafeInteger(id) || id <= 0))
    bad("invalidAccess");
  return [...new Set(value as number[])];
}

function permissions(value: unknown): Permission[] {
  if (!Array.isArray(value) || value.length > PERMISSIONS.length || !value.every(isPermission)) bad("invalidAccess");
  return [...new Set(value as Permission[])];
}

function within(actor: Viewer, values: Permission[]) {
  if (!actor.access?.owner && values.some((p) => !actor.access?.permissions.includes(p))) fail(403, "accessEscalation");
}

function sameMembers<T>(before: T[], after: T[]) {
  return before.length === after.length && before.every((value) => after.includes(value));
}

router.get<AccessOverview>("/api/admin/access", async (c) => {
  const actor = manager(c);
  const badges = allows(actor, "labels.manage") ? await repo.badges() : undefined;
  return {
    roles: await repo.roles(),
    permissions: [...PERMISSIONS],
    badges,
    canEditLimits: actor.access?.owner === true,
  };
});

router.get<RoleMembers>("/api/admin/access/roles/:id/members", async (c) => {
  manager(c);
  const id = Number(c.params[0]);
  const { limit, offset } = paging(c.q, 25, 50);
  if (!Number.isSafeInteger(id) || id < 1 || !Number.isSafeInteger(offset)) return bad("invalidAccess");
  const role = (await repo.roles()).find((role) => role.id === id) ?? missing("notFound");
  const rows = await repo.roleMembers(role, limit + 1, offset);
  return { items: rows.slice(0, limit), hasMore: rows.length > limit };
});

router.post("/api/admin/access/roles", async (c) => {
  const actor = manager(c);
  const name = c.body.name;
  if (typeof name !== "string" || !name.trim() || name.trim().length > 80) return bad("invalidAccess");
  return transact(async (tx) => {
    await repo.lock(tx);
    await currentManager(actor, tx);
    const all = await repo.roles(tx);
    if (all.length >= 100 || all.some((r) => r.name.toLowerCase() === name.trim().toLowerCase())) bad("invalidAccess");
    const [role] = await tx.insert(accessRoles).values({ name: name.trim() }).returning();
    await auditTx(tx, actor, { action: "access.role.create", targetType: "role", targetId: role.id, label: role.name });
    return role;
  });
});

function roleEdit(c: Parameters<typeof manager>[0]) {
  const actor = manager(c);
  const id = Number(c.params[0]);
  const grants = permissions(c.body.permissions);
  const inherits = ids(c.body.inherits);
  const name = c.body.name;
  if (typeof name !== "string" || !name.trim() || name.trim().length > 80) return bad("invalidAccess");
  const readLimit = (key: ContributionLimit) => {
    const value = c.body[key];
    if (value === undefined || value === null) return value;
    const { standard, max } = CONTRIBUTION_LIMITS[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < standard || value > max)
      return bad(key === "imageUploadMb" ? "invalidImageUploadLimit" : "invalidContributionLimit", {
        min: standard,
        max,
      });
    return value;
  };
  return {
    actor,
    id,
    grants,
    inherits,
    name: name.trim(),
    badgeRequested: c.body.badgeId !== undefined,
    tagLimit: readLimit("tagLimit"),
    imageLimit: readLimit("imageLimit"),
    imageUploadMb: readLimit("imageUploadMb"),
  };
}

async function validateRoleEdit(edit: ReturnType<typeof roleEdit>, tx: Parameters<typeof repo.lock>[0]) {
  const { actor, id, grants, inherits, name } = edit;
  await repo.lock(tx);
  await currentManager(actor, tx);
  const all = await repo.roles(tx);
  const role = all.find((r) => r.id === id) ?? bad("invalidAccess");
  if (all.some((r) => r.id !== id && r.name.toLowerCase() === name.toLowerCase())) bad("invalidAccess");
  if (inherits.some((parent) => !all.some((r) => r.id === parent))) bad("invalidAccess");
  const tagLimit = edit.tagLimit === undefined ? role.tagLimit : edit.tagLimit;
  const imageLimit = edit.imageLimit === undefined ? role.imageLimit : edit.imageLimit;
  const imageUploadMb = edit.imageUploadMb === undefined ? role.imageUploadMb : edit.imageUploadMb;
  const limitsMatch =
    tagLimit === role.tagLimit && imageLimit === role.imageLimit && imageUploadMb === role.imageUploadMb;
  const badgeOnly =
    name === role.name && limitsMatch && sameMembers(role.permissions, grants) && sameMembers(role.inherits, inherits);
  if (badgeOnly && edit.badgeRequested) return { all, role, updated: all, updatedRole: role, badgeOnly };
  if (role.system && !actor.access?.owner) fail(403, "permissionDenied");
  if (!actor.access?.owner && !limitsMatch) fail(403, "permissionDenied");
  const updatedRole = { ...role, name, permissions: grants, inherits, tagLimit, imageLimit, imageUploadMb };
  const updated = all.map((r) => (r.id === id ? updatedRole : r));
  if (hasRoleCycle(updated)) bad("accessCycle");
  if (!actor.access?.owner) {
    const blocked = [...new Set([...rolePermissions(all, id), ...rolePermissions(updated, id)])].filter(
      (permission) => !actor.access?.permissions.includes(permission)
    );
    if (blocked.length) fail(403, "rolePermissionsRequired", { permissions: blocked.join(", ") });
  }
  return { all, role, updated, updatedRole, badgeOnly: false };
}

router.post<RoleImpact>("/api/admin/access/roles/:id/preview", async (c) => {
  const edit = roleEdit(c);
  return transact(async (tx) => {
    const { all, updated } = await validateRoleEdit(edit, tx);
    return roleImpact(edit.id, all, updated, tx);
  });
});

router.patch("/api/admin/access/roles/:id", async (c) => {
  const edit = roleEdit(c);
  const { actor, id, grants, inherits, name } = edit;
  await transact(async (tx) => {
    const { role, updatedRole, badgeOnly } = await validateRoleEdit(edit, tx);
    const { tagLimit, imageLimit, imageUploadMb } = updatedRole;
    const requestedBadge = c.body.badgeId;
    const badgeId = requestedBadge === undefined ? (role.badgeId ?? null) : requestedBadge;
    if (
      badgeId !== null &&
      (typeof badgeId !== "number" || !Number.isInteger(badgeId) || badgeId <= 0 || badgeId > 2147483647)
    )
      return bad("invalidAccess");
    if (badgeId !== (role.badgeId ?? null)) {
      if (!allows(actor, "labels.manage")) fail(403, "permissionDenied");
      if (badgeId !== null) {
        const [badge] = await tx
          .select({ id: userLabels.id })
          .from(userLabels)
          .where(eq(userLabels.id, badgeId))
          .for("key share");
        if (!badge) bad("oneThoseTagsNoLonger");
      }
    }
    if (badgeOnly) {
      if (!allows(actor, "labels.manage")) fail(403, "permissionDenied");
      await tx.update(accessRoles).set({ badgeId }).where(eq(accessRoles.id, id));
    } else {
      await tx
        .update(accessRoles)
        .set({ name, tagLimit, imageLimit, imageUploadMb, ...(requestedBadge === undefined ? {} : { badgeId }) })
        .where(eq(accessRoles.id, id));
      await tx.delete(accessRolePermissions).where(eq(accessRolePermissions.roleId, id));
      await tx.delete(accessRoleParents).where(eq(accessRoleParents.roleId, id));
      if (grants.length)
        await tx.insert(accessRolePermissions).values(grants.map((permission) => ({ roleId: id, permission })));
      if (inherits.length)
        await tx.insert(accessRoleParents).values(inherits.map((parentId) => ({ roleId: id, parentId })));
    }
    await auditTx(tx, actor, {
      action: "access.role.update",
      targetType: "role",
      targetId: id,
      label: name,
      data: { before: role, after: { permissions: grants, inherits, badgeId, tagLimit, imageLimit, imageUploadMb } },
    });
  });
  await directoryChanged();
  return { ok: true };
});

router.delete("/api/admin/access/roles/:id", async (c) => {
  const actor = manager(c);
  const id = Number(c.params[0]);
  await transact(async (tx) => {
    await repo.lock(tx);
    await currentManager(actor, tx);
    const all = await repo.roles(tx);
    const role = all.find((r) => r.id === id) ?? bad("invalidAccess");
    if (role.system) bad("protectedAccess");
    within(actor, resolveAccess(all, [id], []).permissions);
    await tx.delete(accessRoles).where(eq(accessRoles.id, id));
    await auditTx(tx, actor, { action: "access.role.delete", targetType: "role", targetId: id, label: role.name });
  });
  await directoryChanged();
  return { ok: true };
});

router.get<UserAccess>("/api/admin/access/users/:name", async (c) => {
  manager(c);
  const user = (await findByName(c.params[0]!)) ?? bad("invalidAccess");
  const [assigned, access] = await Promise.all([repo.userAccess(user.id), accessFor(user.id)]);
  return { id: user.id, username: user.username, ...assigned, effective: access.permissions };
});

router.patch("/api/admin/access/users/:name", async (c) => {
  const actor = manager(c);
  const user = (await findByName(c.params[0]!)) ?? bad("invalidAccess");
  const assigned = ids(c.body.roles);
  if (!Array.isArray(c.body.overrides) || c.body.overrides.length > PERMISSIONS.length) return bad("invalidAccess");
  const overrides: PermissionOverride[] = c.body.overrides.map((v: unknown) => {
    if (
      !v ||
      typeof v !== "object" ||
      !("permission" in v) ||
      !isPermission(v.permission) ||
      !("allow" in v) ||
      typeof v.allow !== "boolean"
    )
      return bad("invalidAccess");
    return { permission: v.permission, allow: v.allow };
  });
  if (new Set(overrides.map((v) => v.permission)).size !== overrides.length) bad("invalidAccess");
  await transact(async (tx) => {
    await repo.lock(tx);
    await currentManager(actor, tx);
    const [all, before] = await Promise.all([repo.roles(tx), repo.userAccess(user.id, tx)]);
    if (before.owner) bad("protectedAccess");
    if (assigned.some((id) => !all.some((r) => r.id === id))) bad("invalidAccess");
    within(
      actor,
      [...before.overrides, ...overrides].map((v) => v.permission)
    );
    for (const roles of [before.roles, assigned]) within(actor, resolveAccess(all, roles, []).permissions);
    await tx.delete(accessUserRoles).where(eq(accessUserRoles.userId, user.id));
    await tx.delete(accessUserPermissions).where(eq(accessUserPermissions.userId, user.id));
    if (assigned.length)
      await tx.insert(accessUserRoles).values(assigned.map((roleId) => ({ userId: user.id, roleId })));
    if (overrides.length)
      await tx.insert(accessUserPermissions).values(overrides.map((v) => ({ userId: user.id, ...v })));
    await auditTx(tx, actor, {
      action: "access.user.update",
      targetType: "user",
      targetId: user.id,
      subjectId: user.id,
      label: user.username,
      data: { before, after: { roles: assigned, overrides } },
    });
  });
  await directoryChanged();
  return { ok: true };
});
