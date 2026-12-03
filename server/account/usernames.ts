import { and, desc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import type { UsernameStatus } from "../../shared/account";
import { db, transact, type Conn } from "../db/client";
import { usernameHistory, users } from "../db/schema";
import { bad, fail, missing } from "../http";
import { auditTx } from "../site/audit";
import { configAdminClaims, configAdmins } from "../site/roles";
import { first, norm, now } from "../util";
import { shortestUsername } from "../../shared/invites";
import { SHORT_PAGES } from "../../shared/paths";
import { inviteCount } from "../invites/repo";
import type { User } from "../users/repo";
import { canUndoUsername, checkUsername, USERNAME_COOLDOWN, USERNAME_RESERVATION } from "./username-policy";

// Registration and renames share a lock: current names and unexpired aliases form one namespace.
export const lockUsernameClaims = (conn: Conn) => conn.execute(sql`SELECT pg_advisory_xact_lock(727002)`);

const reservation = (name: string, at: number) =>
  and(
    eq(usernameHistory.previousNorm, norm(name)),
    gt(usernameHistory.reservedUntil, at),
    isNull(usernameHistory.releasedAt)
  );

// A user's own name and reserved names stay open to them.
/** Short links, staff-sounding names and places the site may link to later. */
const RESERVED = new Set([
  ...Object.keys(SHORT_PAGES),
  "about",
  "abuse",
  "admin",
  "administrator",
  "api",
  "blog",
  "bluesky",
  "donate",
  "everyone",
  "github",
  "help",
  "instagram",
  "login",
  "mod",
  "moderator",
  "news",
  "official",
  "privacy",
  "root",
  "security",
  "settings",
  "signup",
  "sonosphere",
  "staff",
  "status",
  "support",
  "system",
  "terms",
  "tiktok",
  "twitch",
  "twitter",
  "youtube",
]);

export async function usernameUnavailable(name: string, conn: Conn = db, at = now(), self?: number) {
  if (RESERVED.has(norm(name))) return true;
  const others = (column: typeof users.id | typeof usernameHistory.userId) =>
    self === undefined ? undefined : ne(column, self);
  const current = await first(
    conn
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.usernameNorm, norm(name)), others(users.id)))
      .limit(1)
  );
  if (current) return true;
  return !!(await first(
    conn
      .select({ id: usernameHistory.id })
      .from(usernameHistory)
      .where(and(reservation(name, at), others(usernameHistory.userId)))
      .limit(1)
  ));
}

export async function aliasUser(name: string) {
  const row = await first(
    db
      .select({ user: users })
      .from(usernameHistory)
      .innerJoin(users, eq(users.id, usernameHistory.userId))
      .where(reservation(name, now()))
      .orderBy(desc(usernameHistory.id))
      .limit(1)
  );
  return row?.user ?? null;
}

export function usernameOwner(name: string) {
  const current = db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.usernameNorm, norm(name)));
  const alias = db
    .select({ id: usernameHistory.userId })
    .from(usernameHistory)
    .where(reservation(name, now()))
    .orderBy(desc(usernameHistory.id))
    .limit(1);
  return sql<number>`coalesce((${current}), (${alias}))`;
}

// ADMIN_USERS grants staff by name, so only the account already holding a configured name may rename into it.
const adminNameOfOther = (name: string, userId: number, admins: string[], claims: Map<string, number>) =>
  admins.includes(norm(name)) && claims.get(norm(name)) !== userId;

const latestChange = (conn: Conn, id: number) =>
  first(
    conn.select().from(usernameHistory).where(eq(usernameHistory.userId, id)).orderBy(desc(usernameHistory.id)).limit(1)
  );

export async function usernameStatus(user: User): Promise<UsernameStatus> {
  const [latest, invites] = await Promise.all([latestChange(db, user.id), inviteCount(user.id)]);
  return {
    username: user.username,
    changeAfter: user.usernameChangeAfter,
    shortest: shortestUsername(invites),
    undo:
      canUndoUsername(latest, now()) && latest ? { username: latest.previous, expiresAt: latest.reservedUntil } : null,
  };
}

export async function changeUsername(
  userId: number,
  actor: { id: number; username: string },
  requested: unknown,
  undo = false,
  adminOverride = false,
  note = ""
) {
  const [admins, claims, invites] = await Promise.all([configAdmins(), configAdminClaims(), inviteCount(userId)]);
  return transact(async (tx) => {
    await lockUsernameClaims(tx);
    const user =
      (await first(tx.select().from(users).where(eq(users.id, userId)).for("update"))) ?? missing("userNotFound");
    const at = now();
    const latest = await latestChange(tx, userId);
    let next: string;
    if (undo) {
      if (!canUndoUsername(latest, at) || !latest) return bad("usernameChangeNoLongerUndone");
      next = latest.previous;
      await tx.update(usernameHistory).set({ releasedAt: at, undoneAt: at }).where(eq(usernameHistory.id, latest.id));
    } else {
      if (!adminOverride && user.usernameChangeAfter > at) return fail(429, "changeUsernameOnceEvery7");
      checkUsername(requested, adminOverride ? 1 : shortestUsername(invites));
      next = requested;
    }
    if (next === user.username) return bad("chooseDifferentUsername");
    if (await usernameUnavailable(next, tx, at, userId)) return bad("usernameTakenTemporarilyReserved");
    if (adminNameOfOther(next, userId, admins, claims)) return bad("usernameTakenTemporarilyReserved");

    await tx
      .update(usernameHistory)
      .set({ releasedAt: at })
      .where(and(reservation(next, at), eq(usernameHistory.userId, userId)));
    await tx.insert(usernameHistory).values({
      userId,
      previous: user.username,
      previousNorm: user.usernameNorm,
      next,
      createdAt: at,
      reservedUntil: at + USERNAME_RESERVATION,
      isUndo: undo,
    });
    const [updated] = await tx
      .update(users)
      .set({ username: next, usernameNorm: norm(next), usernameChangeAfter: at + USERNAME_COOLDOWN })
      .where(eq(users.id, userId))
      .returning();
    await auditTx(tx, actor, {
      action: undo ? "user.username.undo" : "user.username.change",
      targetType: "user",
      targetId: userId,
      subjectId: userId,
      label: next,
      data: { previous: user.username, next },
      note,
    });
    return updated!;
  });
}

export async function heldUsernames(userId: number) {
  return db
    .select({ username: usernameHistory.previous, expiresAt: usernameHistory.reservedUntil })
    .from(usernameHistory)
    .where(
      and(
        eq(usernameHistory.userId, userId),
        gt(usernameHistory.reservedUntil, now()),
        isNull(usernameHistory.releasedAt)
      )
    );
}

export async function manageUsernames(
  userId: number,
  actor: { id: number; username: string },
  action: "release" | "cooldown",
  note: string
) {
  return transact(async (tx) => {
    await lockUsernameClaims(tx);
    const user =
      (await first(tx.select().from(users).where(eq(users.id, userId)).for("update"))) ?? missing("userNotFound");
    const at = now();
    let released: string[] = [];
    if (action === "release") {
      const rows = await tx
        .update(usernameHistory)
        .set({ releasedAt: at })
        .where(
          and(
            eq(usernameHistory.userId, userId),
            gt(usernameHistory.reservedUntil, at),
            isNull(usernameHistory.releasedAt)
          )
        )
        .returning({ username: usernameHistory.previous });
      released = rows.map((row) => row.username);
    } else {
      await tx.update(users).set({ usernameChangeAfter: 0 }).where(eq(users.id, userId));
    }
    await auditTx(tx, actor, {
      action: `user.username.${action}`,
      targetType: "user",
      targetId: userId,
      subjectId: userId,
      label: user.username,
      note,
      data: action === "release" ? { released } : { previous: user.usernameChangeAfter },
    });
  });
}
