import type { Role } from "../../shared/site";
import type { Conn } from "../db/client";
import { logger } from "../../shared/log";
import { claimAdmins, metaValue, promote } from "./repo";
export { adminCount, clearAdminClaims, setRole } from "./repo";

const log = logger("site");

type Account = { isAdmin: boolean; banned: boolean; role: string; access?: import("../../shared/access").Access };

export function roleOf(u: Account | null | undefined): Role {
  if (!u || u.banned) return "user";
  if (u.access) {
    if (u.access.owner) return "admin";
    if (!u.access.permissions.includes("staff.access")) return "user";
    return u.access.administrator ? "admin" : "moderator";
  }
  if (!u.isAdmin) return "user";
  return u.role === "moderator" ? "moderator" : "admin";
}

export const isStaff = (u: Account | null | undefined) => roleOf(u) !== "user";
export const isAdmin = (u: Account | null | undefined) => roleOf(u) === "admin";

// ADMIN_USERS plus the account the dev import created. The portal can't change or remove them.
export async function configAdmins(): Promise<string[]> {
  const names = (process.env.ADMIN_USERS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  try {
    const marker: unknown = JSON.parse((await metaValue("import")) || "{}");
    const owner = marker && typeof marker === "object" && "owner" in marker ? marker.owner : null;
    if (owner) names.push(String(owner).toLowerCase());
  } catch (e) {
    log.debug("could not read the import owner", { error: e });
  }
  return names;
}

export const configAdminClaims = async (conn?: Conn): Promise<Map<string, number>> =>
  claimAdmins(await configAdmins(), conn);

export const configAdminIds = async (conn?: Conn): Promise<number[]> => [...(await configAdminClaims(conn)).values()];

export const syncAdmins = async (): Promise<void> => {
  const ids = await configAdminIds();
  await promote(ids);
};
