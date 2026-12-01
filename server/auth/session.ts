import { and, eq, gt, inArray, lt, type SQL } from "drizzle-orm";
import { db } from "../db/client";
import { sessions, users } from "../db/schema";
import { digest, now } from "../util";
import { isAdmin, isStaff } from "../site/roles";
import { findById, type User } from "../users/repo";
import { SITE_URL } from "../mail";
import { ipOf } from "../http";
import { noteIp } from "./ips";
import { logger } from "../../shared/log";
import { accessFor } from "../access/service";

const log = logger("auth-session");

const cookieOf = (req: Request, name: string) =>
  new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(req.headers.get("cookie") || "")?.[1] ?? "";
export const hexCookie = (req: Request, name: string) => {
  const v = cookieOf(req, name);
  return /^[a-f0-9]+$/.test(v) ? v : "";
};
export const tokenOf = (req: Request) => hexCookie(req, "sid");
const actAsOf = (req: Request) => Number(cookieOf(req, "act_as")) || null;

const TOUCH_EVERY = 60 * 60;
const touched = new Map<string, number>();

export function clearSessionTouchCache() {
  touched.clear();
}

function touchSession(hash: string, req: Request) {
  const t = now();
  if ((touched.get(hash) ?? 0) > t - TOUCH_EVERY) return;
  if (touched.size >= 50_000) touched.clear();
  touched.set(hash, t);
  db.update(sessions)
    .set({
      lastSeenAt: t,
      ip: ipOf(req).slice(0, 64),
      userAgent: req.headers.get("user-agent")?.slice(0, 512) ?? "",
    })
    .where(and(eq(sessions.token, hash), lt(sessions.lastSeenAt, t - TOUCH_EVERY)))
    .catch((e) => {
      touched.delete(hash);
      log.error("Could not touch session", { error: e });
    });
}

function validSession(match: SQL) {
  return and(match, eq(users.banned, false), gt(sessions.createdAt, now() - SESSION_LIFE));
}

// A full row and a compact recheck: the recheck keeps bans, revocation and credential changes current.
const VIEWER_TTL = 15;
const viewers = new Map<string, { at: number; user: User }>();
const checkCols = {
  lastSeenAt: sessions.lastSeenAt,
  id: users.id,
  username: users.username,
  usernameNorm: users.usernameNorm,
  usernameChangeAfter: users.usernameChangeAfter,
  email: users.email,
  passwordHash: users.passwordHash,
  emailVerifiedAt: users.emailVerifiedAt,
  isAdmin: users.isAdmin,
  role: users.role,
  suspended: users.suspended,
  seenCountry: users.seenCountry,
  seenRegion: users.seenRegion,
  seenAt: users.seenAt,
};

export function clearSessionViewerCache() {
  viewers.clear();
}

export function invalidateSessionViewer(userId: number) {
  for (const [hash, entry] of viewers) {
    if (entry.user.id === userId) viewers.delete(hash);
  }
  actAsTargets.delete(userId);
}

function rememberViewer(hash: string, user: User) {
  if (viewers.size >= 50_000) {
    const at = now();
    for (const [key, entry] of viewers) if (at - entry.at >= VIEWER_TTL) viewers.delete(key);
  }
  viewers.set(hash, { at: now(), user });
}

async function lookupSession(hash: string) {
  const cached = viewers.get(hash);
  if (cached && now() - cached.at < VIEWER_TTL) {
    const [row] = await db
      .select(checkCols)
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(validSession(eq(sessions.token, hash)))
      .limit(1);
    if (!row) {
      viewers.delete(hash);
      return undefined;
    }
    const { lastSeenAt, ...current } = row;
    const user = { ...cached.user, ...current };
    cached.user = user;
    return { user, lastSeenAt };
  }
  const [row] = await db
    .select({ user: users, lastSeenAt: sessions.lastSeenAt })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(validSession(eq(sessions.token, hash)))
    .limit(1);
  if (row) rememberViewer(hash, row.user);
  return row;
}

// Share in-flight reads only so a later upgrade still checks revocation and bans in the database.
const pendingUpgrades = new Map<string, ReturnType<typeof lookupSession>>();

function lookupUpgradeSession(hash: string) {
  const pending = pendingUpgrades.get(hash);
  if (pending) return pending;
  const lookup = lookupSession(hash).finally(() => pendingUpgrades.delete(hash));
  pendingUpgrades.set(hash, lookup);
  return lookup;
}

export async function sessionUser(token: string, req?: Request, upgrade = false) {
  if (!token) return null;
  const hash = digest(token);
  const row = await (upgrade ? lookupUpgradeSession(hash) : lookupSession(hash));
  if (row && req && row.lastSeenAt < now() - TOUCH_EVERY) touchSession(hash, req);
  return row?.user ?? null;
}

export async function sessionActorIds(tokens: string[]): Promise<Map<string, number>> {
  if (!tokens.length) return new Map();
  const hashes = tokens.map(digest);
  const tokensByHash = new Map(hashes.map((hash, index) => [hash, tokens[index]]));
  const rows = await db
    .select({ hash: sessions.token, actorId: users.id })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(validSession(inArray(sessions.token, hashes)));
  return new Map(rows.map(({ hash, actorId }) => [tokensByHash.get(hash)!, actorId]));
}

// local development runs over plain http, where a Secure cookie would never be sent back
export const HTTPS = SITE_URL.startsWith("https:");
export const SECURE = HTTPS ? "; Secure" : "";

export const SESSION_LIFE = 60 * 60 * 24 * 365;
const SEEN_REFRESH = 60 * 60 * 24;
export const sessionCookie = (token: string, maxAge = SESSION_LIFE) =>
  `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${SECURE}`;
export const actAsCookie = (id: number) => `act_as=${id}; Path=/; HttpOnly; SameSite=Lax${SECURE}`;
export const clearActAsCookie = () => `act_as=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${SECURE}`;

export const impersonating = (user: User | null, actor: User | null) => !!user && !!actor && user.id !== actor.id;

// Browsing as someone loads them once per short window instead of once per asset and API call.
const ACT_AS_TTL = 10;
const actAsTargets = new Map<number, { at: number; user: User }>();

export function clearActAsCache() {
  actAsTargets.clear();
}

async function impersonationTarget(id: number): Promise<User | null> {
  const at = now();
  const hit = actAsTargets.get(id);
  if (hit && at - hit.at < ACT_AS_TTL) return hit.user;
  const user = await findById(id);
  if (user) {
    if (actAsTargets.size >= 5_000) actAsTargets.clear();
    actAsTargets.set(id, { at, user });
  }
  return user;
}

// From Cloudflare's own lookup. The region only arrives with its visitor location headers on.
function noteWhere(u: User, req: Request) {
  const country = req.headers.get("cf-ipcountry")?.toUpperCase();
  if (!country || !/^[A-Z][A-Z0-9]$/.test(country) || country === "XX") return;
  const region = req.headers.get("cf-region")?.trim().slice(0, 80) || null;
  if (country === u.seenCountry && region === u.seenRegion && (u.seenAt ?? 0) > now() - SEEN_REFRESH) return;
  db.update(users)
    .set({ seenCountry: country, seenRegion: region, seenAt: now() })
    .where(eq(users.id, u.id))
    .catch((e) => log.error("Could not record visitor location", { userId: u.id, error: e }));
}

export async function viewerOf(req: Request, upgrade = false): Promise<{ user: User | null; actor: User | null }> {
  const found = await sessionUser(tokenOf(req), req, upgrade);
  const actor = found ? { ...found, access: await accessFor(found.id) } : null;
  if (actor) {
    noteWhere(actor, req);
    noteIp(actor, ipOf(req));
  }
  const id = actAsOf(req);
  const canImpersonate = actor?.access
    ? actor.access.owner || actor.access.permissions.includes("users.impersonate")
    : isAdmin(actor);
  if (!actor || !id || !canImpersonate || id === actor.id) return { user: actor, actor };
  const target = await impersonationTarget(id);
  const effective = target ? { ...target, access: await accessFor(target.id) } : null;
  return { user: effective && !effective.banned && !isStaff(effective) ? effective : actor, actor };
}
