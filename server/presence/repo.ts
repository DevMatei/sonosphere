import { aliasedTable, and, eq, gt, sql } from "drizzle-orm";
import { db } from "../db/client";
import { albums, artists, discordRichPresence, nowPlaying, tracks, users } from "../db/schema";
import { now } from "../util";
import type { PresencePreferences } from "../../shared/discord";

export type Link = typeof discordRichPresence.$inferSelect;
type NewLink = typeof discordRichPresence.$inferInsert;

export async function findLink(userId: number): Promise<Link | null> {
  const [row] = await db.select().from(discordRichPresence).where(eq(discordRichPresence.userId, userId));
  return row ?? null;
}

const statusColumns = {
  discordId: discordRichPresence.discordId,
  name: discordRichPresence.name,
  on: discordRichPresence.on,
  broken: discordRichPresence.broken,
  createdAt: discordRichPresence.createdAt,
  image: discordRichPresence.image,
  details: discordRichPresence.details,
  layout: discordRichPresence.layout,
  branding: discordRichPresence.branding,
  activityType: discordRichPresence.activityType,
  customStatus: discordRichPresence.customStatus,
};
export type LinkStatus = Pick<Link, keyof typeof statusColumns>;

export async function findLinkStatus(userId: number): Promise<LinkStatus | null> {
  const [row] = await db.select(statusColumns).from(discordRichPresence).where(eq(discordRichPresence.userId, userId));
  return row ?? null;
}

export async function saveLink(
  row: Omit<NewLink, keyof PresencePreferences>,
  requireSameDiscord = false
): Promise<boolean> {
  const { userId, ...grant } = row;
  const [saved] = await db
    .insert(discordRichPresence)
    .values({ userId, ...grant })
    .onConflictDoUpdate({
      target: discordRichPresence.userId,
      set: grant,
      setWhere: requireSameDiscord ? eq(discordRichPresence.discordId, grant.discordId) : undefined,
    })
    .returning({ userId: discordRichPresence.userId });
  return !!saved;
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
