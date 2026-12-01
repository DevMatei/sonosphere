import { fail, type Ctx, type Viewer } from "./http";
import { isAdmin, isStaff } from "./site/roles";
import { impersonating } from "./auth/session";
import type { Permission } from "../shared/access";

export function permitted(c: Ctx, permission: Permission): Viewer {
  const u = need(c);
  if (u.banned || !u.access || (!u.access.owner && !u.access.permissions.includes(permission)))
    fail(403, "permissionDenied");
  return u;
}

export const need = (c: Ctx): Viewer => c.user ?? fail(401, "needLogin");

// suspended accounts can still listen and scrobble, just not publish
export const poster = (c: Ctx): Viewer => {
  const u = need(c);
  return u.suspended ? fail(403, "accountSuspendedFromPosting") : u;
};

// an admin acting as someone can't read or change credentials, linked services, or sessions
export const owner = (c: Ctx): Viewer => {
  const u = need(c);
  return impersonating(u, c.actor) ? fail(403, "notWhileImpersonating") : u;
};

export const staff = (c: Ctx, permission?: Permission): Viewer => {
  const u = need(c);
  if (permission && u.access) return permitted(c, permission);
  return isStaff(u) ? u : fail(403, "staffOnly");
};

export const adminOnly = (c: Ctx, permission?: Permission): Viewer => {
  if (permission && c.user?.access) return permitted(c, permission);
  const u = staff(c);
  return isAdmin(u) ? u : fail(403, "adminsOnly");
};

export const confirmed = (u: Viewer): Viewer => (u.emailVerifiedAt || isStaff(u) ? u : fail(403, "confirmEmailFirst"));
