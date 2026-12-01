import { and, eq, inArray, ne } from "drizzle-orm";
import { db, type Conn, type Tx } from "../db/client";
import { apiSessions, apiTokens, emailTokens, journals, modNotes, sessions, shouts, users } from "../db/schema";
import { notifyWatched } from "../discord/repo";
import { digest } from "../util";
import { countryCode } from "../../shared/countries";
import { bad, missing, type Viewer } from "../http";
import { handOffGroupsForUsersTx } from "../dm/groups.repo";

type ProfileFields = Partial<
  Pick<
    typeof users.$inferInsert,
    | "realname"
    | "pronouns"
    | "about"
    | "country"
    | "profileLinks"
    | "hideRecent"
    | "privateListening"
    | "shoutsEnabled"
    | "notifyPopups"
    | "dmPolicy"
    | "emailNotify"
    | "emailMuted"
    | "digestAt"
    | "theme"
    | "locale"
    | "playbackOrder"
    | "useProfileTheme"
    | "usernameFont"
    | "profileAccent"
    | "profileAccentEnd"
  >
>;

export async function lockProfile(tx: Tx, userId: number): Promise<Viewer> {
  const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
  return user ?? missing("userNotFound");
}

export async function updateProfile(conn: Conn, current: Viewer, fields: ProfileFields): Promise<Viewer> {
  if (!Object.values(fields).some((value) => value !== undefined)) return current;
  const next = fields.country === undefined ? fields : { ...fields, countryCode: countryCode(fields.country) ?? "" };
  const [updated] = await conn.update(users).set(next).where(eq(users.id, current.id)).returning();
  return updated ?? missing("userNotFound");
}
export async function setPasswordHash(
  userId: number,
  passwordHash: string,
  expectedHash: string,
  keepToken: string
): Promise<void> {
  await db.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
    if (!user || user.passwordHash !== expectedHash) bad("credentialsChangedRefreshTryAgain");
    await tx.update(users).set({ passwordHash }).where(eq(users.id, userId));
    await tx.delete(emailTokens).where(eq(emailTokens.userId, userId));
    await tx.delete(sessions).where(and(eq(sessions.userId, userId), ne(sessions.token, digest(keepToken))));
    await tx.delete(apiSessions).where(eq(apiSessions.userId, userId));
    await tx.delete(apiTokens).where(eq(apiTokens.userId, userId));
  });
}
export async function deleteAccount(userId: number): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    if (!row) return false;
    await deleteLockedAccountsTx(tx, [row.id]);
    return true;
  });
}

// Shouts target profiles and journals by type and id, so they don't cascade.
export async function deleteLockedAccountsTx(tx: Tx, userIds: number[]): Promise<void> {
  const ownJournals = tx.select({ id: journals.id }).from(journals).where(inArray(journals.userId, userIds));
  await tx.delete(shouts).where(and(eq(shouts.targetType, "journal"), inArray(shouts.targetId, ownJournals)));
  await tx.delete(shouts).where(and(eq(shouts.targetType, "user"), inArray(shouts.targetId, userIds)));
  await tx.delete(modNotes).where(inArray(modNotes.userId, userIds));
  await handOffGroupsForUsersTx(tx, userIds);
  await tx.delete(users).where(inArray(users.id, userIds));
  for (const id of userIds) await notifyWatched(tx, id);
}
