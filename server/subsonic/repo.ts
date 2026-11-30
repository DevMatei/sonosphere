import { and, eq } from "drizzle-orm";
import { db } from "../db/client";
import { subsonicLinks } from "../db/schema";
import { forgetActiveLink } from "../music/repo";

export type Link = typeof subsonicLinks.$inferSelect;
export type LinkFields = Pick<
  Link,
  "url" | "username" | "password" | "name" | "version" | "openSubsonic" | "tokenAuth" | "createdAt"
>;

export async function saveLink(userId: number, fields: LinkFields): Promise<void> {
  await db
    .insert(subsonicLinks)
    .values({ userId, ...fields })
    .onConflictDoUpdate({ target: subsonicLinks.userId, set: fields });
  forgetActiveLink(userId);
}

export async function setTokenAuth(link: Link, tokenAuth: boolean): Promise<void> {
  await db
    .update(subsonicLinks)
    .set({ tokenAuth })
    .where(and(eq(subsonicLinks.userId, link.userId), eq(subsonicLinks.password, link.password)));
  forgetActiveLink(link.userId);
}

export async function removeLink(userId: number): Promise<void> {
  await db.delete(subsonicLinks).where(eq(subsonicLinks.userId, userId));
  forgetActiveLink(userId);
}
