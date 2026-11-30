import { aliasedTable, and, eq, gt, sql } from "drizzle-orm";
import { db } from "../db/client";
import { albums, artists, discordRichPresence, nowPlaying, tracks, users } from "../db/schema";
import { now } from "../util";
import type { PresencePreferences } from "../../shared/discord";

export type Link = typeof discordRichPresence.$inferSelect;
type NewLink = typeof discordRichPresence.$inferInsert;

export async function findLink(userId: number): Promise<(Link & { banned: boolean }) | null> {
  const [row] = await db
    .select({ link: discordRichPresence, banned: users.banned })
    .from(discordRichPresence)
    .innerJoin(users, eq(users.id, discordRichPresence.userId))
    .where(eq(discordRichPresence.userId, userId));
  return row ? { ...row.link, banned: row.banned } : null;
}

export async function saveLink(row: Omit<NewLink, keyof PresencePreferences>): Promise<void> {
  const { userId, ...grant } = row;
  await db
    .insert(discordRichPresence)
    .values({ userId, ...grant })
    .onConflictDoUpdate({ target: discordRichPresence.userId, set: grant });
}

export async function updateLink(userId: number, set: Partial<Omit<NewLink, "userId">>): Promise<Link | null> {
  const [row] = await db.update(discordRichPresence).set(set).where(eq(discordRichPresence.userId, userId)).returning();
  return row ?? null;
}

export async function dropLink(userId: number): Promise<void> {
  await db.delete(discordRichPresence).where(eq(discordRichPresence.userId, userId));
}

const trackAlbum = aliasedTable(albums, "track_album");

export function playingLinks(userId?: number) {
  return db
    .select({
      link: discordRichPresence,
      playing: {
        trackId: tracks.id,
        title: tracks.title,
        duration: tracks.duration,
        artist: artists.name,
        album: albums.title,
        image: sql<string | null>`COALESCE(${albums.imageId}, ${trackAlbum.imageId}, ${artists.imageId})`,
        startedAt: nowPlaying.startedAt,
      },
    })
    .from(nowPlaying)
    .innerJoin(discordRichPresence, eq(discordRichPresence.userId, nowPlaying.userId))
    .innerJoin(users, eq(users.id, nowPlaying.userId))
    .innerJoin(tracks, eq(tracks.id, nowPlaying.trackId))
    .innerJoin(artists, eq(artists.id, tracks.artistId))
    .leftJoin(albums, eq(albums.id, sql`COALESCE(${nowPlaying.albumId}, ${tracks.albumId})`))
    .leftJoin(trackAlbum, eq(trackAlbum.id, tracks.albumId))
    .where(
      and(
        userId === undefined ? undefined : eq(nowPlaying.userId, userId),
        gt(nowPlaying.expiresAt, now()),
        eq(discordRichPresence.on, true),
        eq(discordRichPresence.broken, false),
        eq(users.banned, false)
      )
    );
}

export type PlayingLink = Awaited<ReturnType<typeof playingLinks>>[number];

export const playingLink = (userId: number) => playingLinks(userId).limit(1);
