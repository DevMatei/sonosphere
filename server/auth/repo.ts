import { and, count, eq, ne, or, sql } from "drizzle-orm";
import { db, transact } from "../db/client";
import { lockUsernameClaims, usernameUnavailable } from "../account/usernames";
import { bad, ipOf } from "../http";
import type { Locale } from "../../shared/i18n/core";
import { notifications, reports, sessions, users } from "../db/schema";
import { addLink, type OAuthLink } from "./oauth/repo";
import { digest, first, norm, now } from "../util";
import type { User } from "../users/repo";

export async function createSession(token: string, userId: number, req?: Request): Promise<void> {
  await db.insert(sessions).values({
    token: digest(token),
    userId,
    createdAt: now(),
    lastSeenAt: now(),
    userAgent: req?.headers.get("user-agent")?.slice(0, 512) ?? "",
    ip: req ? ipOf(req).slice(0, 64) : "",
  });
}
export async function deleteSession(token: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.token, digest(token)));
}

export const findByLogin = (ident: string): Promise<User | null> =>
  first(
    db
      .select()
      .from(users)
      .where(or(eq(users.usernameNorm, ident), eq(users.email, ident)))
      .limit(1)
  );

export async function emailTaken(email: string, exceptId = 0): Promise<boolean> {
  const row = await first(
    db
      .select({ one: sql`1` })
      .from(users)
      .where(and(eq(users.email, email), ne(users.id, exceptId)))
      .limit(1)
  );
  return !!row;
}

export async function createUser(
  username: string,
  email: string,
  passwordHash: string,
  locale: Locale,
  emailVerified = false,
  link?: OAuthLink
): Promise<number> {
  return transact(async (tx) => {
    await lockUsernameClaims(tx);
    if (await usernameUnavailable(username, tx)) return bad("usernameTakenTemporarilyReserved");
    const [row] = await tx
      .insert(users)
      .values({
        username,
        usernameNorm: norm(username),
        email,
        passwordHash,
        locale,
        registeredAt: now(),
        emailVerifiedAt: emailVerified ? now() : null,
      })
      .returning({ id: users.id });
    if (!row) throw new Error("The new account was not stored");
    if (link) await addLink(link, row.id, tx);
    return row.id;
  });
}

export const openReportCount = async (): Promise<number> =>
  (await first(db.select({ c: count() }).from(reports).where(eq(reports.status, "open"))))?.c ?? 0;
export async function unreadCount(userId: number): Promise<number> {
  const row = await first(
    db
      .select({ c: count() })
      .from(notifications)
      .where(and(eq(notifications.userId, userId), sql`${notifications.read} = false`))
  );
  return row?.c ?? 0;
}
