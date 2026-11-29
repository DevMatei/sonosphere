import { eq } from "drizzle-orm";
import { db } from "../db/client";
import { jellyfinLinks } from "../db/schema";
import { forgetActiveLink } from "../music/repo";

export type Link = typeof jellyfinLinks.$inferSelect;
export type LinkFields = Pick<
  Link,
  "url" | "username" | "password" | "jellyfinUserId" | "deviceId" | "name" | "version" | "createdAt"
>;

export async function saveLink(userId: number, fields: LinkFields): Promise<void> {
  await db
    .insert(jellyfinLinks)
    .values({ userId, ...fields })
    .onConflictDoUpdate({ target: jellyfinLinks.userId, set: fields });
  forgetActiveLink(userId);
}

export async function removeLink(userId: number): Promise<void> {
  await db.delete(jellyfinLinks).where(eq(jellyfinLinks.userId, userId));
  forgetActiveLink(userId);
}
