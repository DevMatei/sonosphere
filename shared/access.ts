export const PERMISSIONS = [
  "staff.access",
  "dashboard.read",
  "reports.read",
  "reports.manage",
  "users.read",
  "users.private.read",
  "users.suspend",
  "users.ban",
  "users.probation",
  "users.verify",
  "users.sessions",
  "users.delete",
  "users.rename",
  "users.impersonate",
  "notes.manage",
  "content.read",
  "content.manage",
  "catalogue.manage",
  "messages.moderate",
  "messages.transcripts",
  "audit.read",
  "settings.manage",
  "database.manage",
  "changelog.manage",
  "cosmetics.manage",
  "labels.manage",
  "access.manage",
  "shouts.publish",
  "journals.publish",
  "playlists.manage",
  "events.manage",
  "messages.send",
  "wiki.edit",
  "tags.manage",
  "images.upload",
  "listening.write",
] as const;

export type Permission = (typeof PERMISSIONS)[number];
export type PermissionOverride = { permission: Permission; allow: boolean };
export type Access = { owner: boolean; permissions: Permission[]; roles: number[]; administrator?: boolean };
export type AccessRole = {
  id: number;
  name: string;
  system: string | null;
  permissions: Permission[];
  inherits: number[];
};
export type AccessOverview = { roles: AccessRole[]; permissions: Permission[] };
export type UserAccess = {
  id: number;
  username: string;
  owner: boolean;
  roles: number[];
  overrides: PermissionOverride[];
  effective: Permission[];
};

export const MEMBER_PERMISSIONS: Permission[] = [
  "shouts.publish",
  "journals.publish",
  "playlists.manage",
  "events.manage",
  "messages.send",
  "wiki.edit",
  "tags.manage",
  "images.upload",
  "listening.write",
];

export const MODERATOR_PERMISSIONS: Permission[] = [
  "staff.access",
  "dashboard.read",
  "reports.read",
  "reports.manage",
  "users.read",
  "users.suspend",
  "users.probation",
  "notes.manage",
  "content.read",
  "content.manage",
  "messages.moderate",
  "audit.read",
];

export function isPermission(value: unknown): value is Permission {
  return typeof value === "string" && PERMISSIONS.includes(value as Permission);
}

export function resolveAccess(
  roles: AccessRole[],
  assigned: number[],
  overrides: PermissionOverride[],
  owner = false
): Access {
  const byId = new Map(roles.map((role) => [role.id, role]));
  const visited = new Set<number>();
  const permissions = new Set<Permission>();
  const visit = (id: number) => {
    if (visited.has(id)) return;
    visited.add(id);
    const role = byId.get(id);
    if (!role) return;
    for (const permission of role.permissions) permissions.add(permission);
    for (const parent of role.inherits) visit(parent);
  };
  for (const role of roles) if (role.system === "default") visit(role.id);
  for (const id of assigned) visit(id);
  for (const override of overrides) {
    if (override.allow) permissions.add(override.permission);
    else permissions.delete(override.permission);
  }
  const administrator = roles.some((role) => role.system === "admin" && visited.has(role.id));
  return { owner, permissions: owner ? [...PERMISSIONS] : [...permissions], roles: assigned, administrator };
}

export function allows(
  user: { banned?: boolean; isAdmin?: boolean; role?: string; access?: Access } | null | undefined,
  permission: Permission
): boolean {
  if (!user || user.banned) return false;
  if (user.access) return user.access.owner || user.access.permissions.includes(permission);
  if (!user.isAdmin) return false;
  return user.role === "moderator" ? MODERATOR_PERMISSIONS.includes(permission) : true;
}

export function hasRoleCycle(roles: AccessRole[]): boolean {
  const byId = new Map(roles.map((role) => [role.id, role]));
  const active = new Set<number>();
  const done = new Set<number>();
  const visit = (id: number): boolean => {
    if (active.has(id)) return true;
    if (done.has(id)) return false;
    active.add(id);
    if (byId.get(id)?.inherits.some(visit)) return true;
    active.delete(id);
    done.add(id);
    return false;
  };
  return roles.some((role) => visit(role.id));
}
