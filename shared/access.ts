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
  "tags.higherLimit",
  "images.upload",
  "images.higherLimit",
  "images.largerUpload",
  "listening.write",
] as const;

export type Permission = (typeof PERMISSIONS)[number];
export type PermissionOverride = { permission: Permission; allow: boolean };
export const CONTRIBUTION_LIMITS = {
  tagLimit: { permission: "tags.higherLimit", standard: 100, max: 3000 },
  imageLimit: { permission: "images.higherLimit", standard: 20, max: 1000 },
  imageUploadMb: { permission: "images.largerUpload", standard: 8, max: 32 },
} as const;
export type ContributionLimit = keyof typeof CONTRIBUTION_LIMITS;
export const CONTRIBUTION_LIMIT_KEYS = Object.keys(CONTRIBUTION_LIMITS) as ContributionLimit[];
type ContributionLimits = Partial<Record<ContributionLimit, number | null>>;
export type Access = {
  owner: boolean;
  permissions: Permission[];
  roles: number[];
  administrator?: boolean;
  limits?: ContributionLimits;
};
export type AccessRole = ContributionLimits & {
  id: number;
  name: string;
  system: string | null;
  permissions: Permission[];
  inherits: number[];
  badgeId?: number | null;
};
export type AccessOverview = {
  roles: AccessRole[];
  permissions: Permission[];
  badges?: { id: number; text: string }[];
  canEditLimits?: boolean;
};
export type RoleImpact = {
  added: Permission[];
  removed: Permission[];
  affectedUsers: number;
  inheritingRoles: Pick<AccessRole, "id" | "name">[];
};
export type RoleMembers = {
  items: { id: number; username: string }[];
  hasMore: boolean;
};
export type UserAccess = {
  id: number;
  username: string;
  owner: boolean;
  roles: number[];
  overrides: PermissionOverride[];
  effective: Permission[];
};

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

function visitRoles(roles: AccessRole[], roots: number[], found: (role: AccessRole, path: AccessRole[]) => void) {
  const byId = new Map(roles.map((role) => [role.id, role]));
  const visited = new Set<number>();
  const path: AccessRole[] = [];
  const visit = (id: number) => {
    if (visited.has(id)) return;
    visited.add(id);
    const role = byId.get(id);
    if (!role) return;
    path.push(role);
    found(role, path);
    for (const parent of role.inherits) visit(parent);
    path.pop();
  };
  for (const id of roots) visit(id);
  return visited;
}

function defaultRoles(roles: AccessRole[]) {
  return roles.filter((role) => role.system === "default").map((role) => role.id);
}

export function rolePermissions(roles: AccessRole[], id: number): Permission[] {
  const permissions = new Set<Permission>();
  visitRoles(
    roles.filter((role) => role.system !== "default" || role.id === id),
    [id],
    (role) => {
      for (const permission of role.permissions) permissions.add(permission);
    }
  );
  return [...permissions];
}

export function resolveAccess(
  roles: AccessRole[],
  assigned: number[],
  overrides: PermissionOverride[],
  owner = false
): Access {
  const permissions = new Set<Permission>();
  const limits: ContributionLimits = {};
  const visited = visitRoles(roles, [...defaultRoles(roles), ...assigned], (role) => {
    for (const permission of role.permissions) permissions.add(permission);
    for (const key of CONTRIBUTION_LIMIT_KEYS) {
      const limit = role[key];
      if (limit != null && role.permissions.includes(CONTRIBUTION_LIMITS[key].permission)) {
        limits[key] = Math.max(limit, limits[key] ?? 0);
      }
    }
  });
  for (const override of overrides) {
    if (override.allow) permissions.add(override.permission);
    else permissions.delete(override.permission);
  }
  const administrator = roles.some((role) => role.system === "admin" && visited.has(role.id));
  for (const key of CONTRIBUTION_LIMIT_KEYS) {
    if (!owner && !permissions.has(CONTRIBUTION_LIMITS[key].permission)) delete limits[key];
  }
  return {
    owner,
    permissions: owner ? [...PERMISSIONS] : [...permissions],
    roles: assigned,
    administrator,
    ...(Object.keys(limits).length ? { limits } : {}),
  };
}

export function contributionLimit(user: { access?: Access }, key: ContributionLimit) {
  return user.access?.limits?.[key] ?? CONTRIBUTION_LIMITS[key].standard;
}

export function explainAccess(roles: AccessRole[], assigned: number[], overrides: PermissionOverride[], owner = false) {
  const effective = new Set(resolveAccess(roles, assigned, overrides, owner).permissions);
  const direct = new Map(overrides.map(({ permission, allow }) => [permission, allow]));
  const grants = new Map<Permission, { kind: "default" | "assigned"; path: AccessRole[] }[]>();
  const collect = (roots: number[], kind: "default" | "assigned") => {
    for (const root of new Set(roots)) {
      visitRoles(roles, [root], (role, path) => {
        for (const permission of new Set(role.permissions)) {
          const sources = grants.get(permission) ?? [];
          sources.push({ kind, path: [...path] });
          grants.set(permission, sources);
        }
      });
    }
  };

  collect(defaultRoles(roles), "default");
  collect(assigned, "assigned");
  return PERMISSIONS.map((permission) => ({
    permission,
    allowed: effective.has(permission),
    owner,
    override: direct.get(permission),
    grants: grants.get(permission) ?? [],
  }));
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
