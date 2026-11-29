import { eq } from "drizzle-orm";
import { db } from "../db/client";
import { jellyfinLinks, subsonicLinks } from "../db/schema";
import type { MusicKind } from "../../shared/music";

export type Active =
  | { kind: "subsonic"; link: typeof subsonicLinks.$inferSelect }
  | { kind: "jellyfin"; link: typeof jellyfinLinks.$inferSelect };

const LINK_TTL_MS = 5_000;
const MAX_LINKS = 500;
const activeLinks = new Map<number, { link: Promise<Active | null>; until: number }>();

export function forgetActiveLink(userId: number): void {
  activeLinks.delete(userId);
}

export function findActive(userId: number): Promise<Active | null> {
  const now = Date.now();
  const cached = activeLinks.get(userId);
  if (cached && cached.until > now) return cached.link;

  activeLinks.delete(userId);
  if (activeLinks.size >= MAX_LINKS) {
    const oldest = activeLinks.keys().next().value;
    if (oldest !== undefined) activeLinks.delete(oldest);
  }
  const link = readActive(userId).catch((error) => {
    if (activeLinks.get(userId)?.link === link) forgetActiveLink(userId);
    throw error;
  });
  activeLinks.set(userId, { link, until: now + LINK_TTL_MS });
  return link;
}

async function readActive(userId: number): Promise<Active | null> {
  const [subsonic, jellyfin] = await Promise.all([
    db.select().from(subsonicLinks).where(eq(subsonicLinks.userId, userId)).limit(1),
    db.select().from(jellyfinLinks).where(eq(jellyfinLinks.userId, userId)).limit(1),
  ]);
  const sub = subsonic[0];
  const jel = jellyfin[0];
  if (sub && jel) {
    return sub.createdAt >= jel.createdAt ? { kind: "subsonic", link: sub } : { kind: "jellyfin", link: jel };
  }
  if (sub) return { kind: "subsonic", link: sub };
  if (jel) return { kind: "jellyfin", link: jel };
  return null;
}

export async function removeOther(userId: number, kept: MusicKind): Promise<void> {
  if (kept === "subsonic") await db.delete(jellyfinLinks).where(eq(jellyfinLinks.userId, userId));
  else await db.delete(subsonicLinks).where(eq(subsonicLinks.userId, userId));
  forgetActiveLink(userId);
}
