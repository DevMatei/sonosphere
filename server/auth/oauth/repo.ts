import { and, eq, or } from "drizzle-orm";
import { db, transact, type Conn, type Tx } from "../../db/client";
import { oauthAccounts, users } from "../../db/schema";
import { notifyWatched } from "../../discord/repo";
import { first, now } from "../../util";

export type Link = typeof oauthAccounts.$inferSelect;

export const findLink = (provider: string, subject: string): Promise<Link | null> =>
  first(
    db
      .select()
      .from(oauthAccounts)
      .where(and(eq(oauthAccounts.provider, provider), eq(oauthAccounts.subject, subject)))
      .limit(1)
  );
export const findLinkedUser = (provider: string, subject: string) =>
  first(
    db
      .select({ link: oauthAccounts, user: users })
      .from(oauthAccounts)
      .leftJoin(users, eq(users.id, oauthAccounts.userId))
      .where(and(eq(oauthAccounts.provider, provider), eq(oauthAccounts.subject, subject)))
      .limit(1)
  );

export const linksForCallback = (provider: string, subject: string, userId: number): Promise<Link[]> =>
  db
    .select()
    .from(oauthAccounts)
    .where(
      and(
        eq(oauthAccounts.provider, provider),
        or(eq(oauthAccounts.subject, subject), eq(oauthAccounts.userId, userId))
      )
    );

export const linksOf = (userId: number): Promise<Link[]> =>
  db.select().from(oauthAccounts).where(eq(oauthAccounts.userId, userId));

export type OAuthLink = { provider: string; subject: string; name: string };
export async function addLink({ provider, subject, name }: OAuthLink, userId: number, tx?: Tx): Promise<void> {
  const insert = (conn: Conn) =>
    conn.insert(oauthAccounts).values({ provider, subject, userId, name: name.slice(0, 100), createdAt: now() });
  if (provider !== "discord") {
    await insert(tx ?? db);
    return;
  }
  const linkDiscord = async (tx: Tx) => {
    await insert(tx);
    await notifyWatched(tx, userId);
  };
  if (tx) await linkDiscord(tx);
  else await transact(linkDiscord);
}
export async function renameLink(provider: string, subject: string, name: string): Promise<void> {
  await db
    .update(oauthAccounts)
    .set({ name: name.slice(0, 100) })
    .where(and(eq(oauthAccounts.provider, provider), eq(oauthAccounts.subject, subject)));
}
export async function unlink(userId: number, provider: string): Promise<"ok" | "missing" | "last"> {
  return transact(async (tx) => {
    const [user] = await tx
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    if (!user) return "missing";
    const links = await tx
      .select({ provider: oauthAccounts.provider })
      .from(oauthAccounts)
      .where(eq(oauthAccounts.userId, userId));
    if (!links.some((link) => link.provider === provider)) return "missing";
    if (!user.passwordHash && links.length === 1) return "last";
    await tx.delete(oauthAccounts).where(and(eq(oauthAccounts.userId, userId), eq(oauthAccounts.provider, provider)));
    if (provider === "discord") await notifyWatched(tx, userId);
    return "ok";
  });
}
