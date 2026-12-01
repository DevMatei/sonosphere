import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { db, transact, type Tx } from "../db/client";
import { discordPresence, meta, oauthAccounts, scrobbles, spotifyLinks, users } from "../db/schema";
import { first, now } from "../util";

export type Optin = typeof discordPresence.$inferSelect;
export type Watched = { discordId: string; userId: number; spotify: boolean };

const WATCHED_CHANNEL = "discord_watched";

export async function notifyWatched(tx: Tx, userId: number) {
  await tx.execute(sql`select pg_notify(${WATCHED_CHANNEL}, ${String(userId)})`);
}

export async function listenWatched(changed: (userId: number) => void, reconnect: () => void) {
  const { pg } = await import("../db/client");
  return pg.listen(
    WATCHED_CHANNEL,
    (id) => {
      const userId = Number(id);
      if (Number.isSafeInteger(userId) && userId > 0) changed(userId);
    },
    reconnect
  );
}

export async function discordIdOf(userId: number): Promise<string | null> {
  const [row] = await db
    .select({ subject: oauthAccounts.subject })
    .from(oauthAccounts)
    .where(and(eq(oauthAccounts.userId, userId), eq(oauthAccounts.provider, "discord")));
  return row?.subject ?? null;
}

export async function findOptin(userId: number): Promise<Optin | null> {
  const [row] = await db.select().from(discordPresence).where(eq(discordPresence.userId, userId));
  return row ?? null;
}

export async function setOptin(userId: number, on: boolean) {
  await transact(async (tx) => {
    const changed = on
      ? await tx
          .insert(discordPresence)
          .values({ userId, createdAt: now() })
          .onConflictDoNothing()
          .returning({ userId: discordPresence.userId })
      : await tx.delete(discordPresence).where(eq(discordPresence.userId, userId)).returning({
          userId: discordPresence.userId,
        });
    if (changed.length) await notifyWatched(tx, userId);
  });
}

export async function watched(userIds?: number[]): Promise<Watched[]> {
  return db
    .select({
      discordId: oauthAccounts.subject,
      userId: discordPresence.userId,
      spotify: sql<boolean>`${spotifyLinks.userId} is not null and ${spotifyLinks.broken} is null`,
    })
    .from(discordPresence)
    .innerJoin(users, eq(users.id, discordPresence.userId))
    .innerJoin(
      oauthAccounts,
      and(eq(oauthAccounts.userId, discordPresence.userId), eq(oauthAccounts.provider, "discord"))
    )
    .leftJoin(spotifyLinks, eq(spotifyLinks.userId, discordPresence.userId))
    .where(
      and(eq(users.banned, false), eq(users.suspended, false), userIds && inArray(discordPresence.userId, userIds))
    );
}

export async function sentAround(userId: number, at: number, within: number) {
  return db
    .select({ artist: scrobbles.sentArtist, track: scrobbles.sentTrack })
    .from(scrobbles)
    .where(
      and(eq(scrobbles.userId, userId), gte(scrobbles.playedAt, at - within), lte(scrobbles.playedAt, at + within))
    );
}

export async function counted(userId: number) {
  await db.update(discordPresence).set({ lastPlayAt: now() }).where(eq(discordPresence.userId, userId));
}

// Discord ids of linked accounts in good standing, mapped to their Sonosphere user.
export async function linkedAccounts(): Promise<Map<string, number>> {
  const rows = await db
    .select({ discordId: oauthAccounts.subject, userId: users.id })
    .from(oauthAccounts)
    .innerJoin(users, eq(users.id, oauthAccounts.userId))
    .where(and(eq(oauthAccounts.provider, "discord"), eq(users.banned, false), eq(users.suspended, false)));
  return new Map(rows.map((r) => [r.discordId, r.userId]));
}

const ROLES_KEY = "discord-roles";
export type RoleIds = { linked: string; tiers: string[] };

export async function roleIds(): Promise<RoleIds | null> {
  const row = await first(db.select({ value: meta.value }).from(meta).where(eq(meta.key, ROLES_KEY)));
  return row ? JSON.parse(row.value) : null;
}

export async function saveRoleIds(ids: RoleIds) {
  const value = JSON.stringify(ids);
  await db.insert(meta).values({ key: ROLES_KEY, value }).onConflictDoUpdate({ target: meta.key, set: { value } });
}
