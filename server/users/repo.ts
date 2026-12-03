import { withLoved } from "../listening/loved";
import { and, count, countDistinct, desc, eq, inArray, min, or, sql } from "drizzle-orm";
import { trackImage } from "../catalog/art";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../db/client";
import {
  albums,
  artists,
  blocks,
  follows,
  journals,
  lovedTracks,
  scrobbles,
  shouts,
  taggings,
  tags,
  trackArtists,
  tracks,
  userLastScrobbles,
  userTracks,
  users,
} from "../db/schema";
import { first, norm, now } from "../util";
import type { TagCount } from "../../shared/tags";
import { aliasUser } from "../account/usernames";
import type { LovedTrack, Person, PublicUser, TaggedItem } from "../../shared/users";
import { appearanceCols, styleCols, userAppearance } from "./appearance";

export type User = typeof users.$inferSelect & { access?: import("../../shared/access").Access };

export const openListener = () =>
  and(eq(users.hideRecent, false), eq(users.privateListening, false), eq(users.banned, false));
export const publicCols = {
  ...styleCols,
  id: users.id,
  username: users.username,
  realname: users.realname,
  country: users.country,
  image: users.imageId,
};

type Named = Pick<
  User,
  "id" | "username" | "realname" | "country" | "usernameFont" | "profileAccent" | "profileAccentEnd"
>;
// Accepts a stored row or a row selected with `publicCols`.
export const publicUser = (u: Named & ({ imageId: string | null } | { image: string | null })): PublicUser => ({
  ...userAppearance(u),
  id: u.id,
  username: u.username,
  realname: u.realname,
  country: u.country,
  image: "imageId" in u ? u.imageId : u.image,
});

export const findByName = async (name: string): Promise<User | null> =>
  (await first(
    db
      .select()
      .from(users)
      .where(eq(users.usernameNorm, norm(name)))
      .limit(1)
  )) ?? aliasUser(name);
export async function findNames(names: string[]): Promise<Map<string, User>> {
  const found = new Map<string, User>();
  const keys = [...new Set(names.map(norm))];
  if (!keys.length) return found;
  const byNorm = new Map(
    (await db.select().from(users).where(inArray(users.usernameNorm, keys))).map((row) => [row.usernameNorm, row])
  );
  const missing = keys.filter((key) => !byNorm.has(key));
  const aliases = await Promise.all(missing.map((key) => aliasUser(key)));
  for (let i = 0; i < missing.length; i++) {
    const user = aliases[i];
    if (user) byNorm.set(missing[i]!, user);
  }
  for (const name of names) {
    const user = byNorm.get(norm(name));
    if (user) found.set(name, user);
  }
  return found;
}
export const findById = (id: number): Promise<User | null> =>
  first(db.select().from(users).where(eq(users.id, id)).limit(1));

export const findByIds = (ids: number[]): Promise<User[]> =>
  ids.length ? db.select().from(users).where(inArray(users.id, ids)) : Promise.resolve([]);

export async function blockedEither(a: number, b: number): Promise<boolean> {
  const either = or(
    and(eq(blocks.blockerId, a), eq(blocks.blockedId, b)),
    and(eq(blocks.blockerId, b), eq(blocks.blockedId, a))
  );
  return !!(await first(db.select({ one: sql`1` }).from(blocks).where(either).limit(1)));
}

// Those of `among` who have blocked, or been blocked by, any of `of`.
export async function blockedAmong(of: number[], among: number[]): Promise<Set<number>> {
  const rows = await db
    .select({ blocker: blocks.blockerId, blocked: blocks.blockedId })
    .from(blocks)
    .where(
      or(
        and(inArray(blocks.blockerId, of), inArray(blocks.blockedId, among)),
        and(inArray(blocks.blockedId, of), inArray(blocks.blockerId, among))
      )
    );
  const others = new Set(among);
  return new Set(rows.map((r) => (others.has(r.blocked) ? r.blocked : r.blocker)));
}

const total = async (rows: PromiseLike<{ c: number }[]>) => (await rows)[0]?.c ?? 0;
const found = async (rows: PromiseLike<unknown[]>) => (await rows).length > 0;

const FOLLOW_COUNT_TTL = 60_000;
const MAX_FOLLOW_COUNTS = 10_000;
type FollowCounts = { followers: number; following: number };
const followCountsCache = new Map<number, { counts: FollowCounts; expiresAt: number }>();
const followCountsPending = new Map<number, Promise<FollowCounts>>();

async function loadFollowCounts(userId: number): Promise<FollowCounts> {
  const [row] = await db.execute<FollowCounts>(sql`
    SELECT
      (SELECT count(*) FROM ${follows} f JOIN ${users} u ON u.id = f.follower_id
        WHERE f.followee_id = ${userId} AND u.banned = false)::int AS followers,
      (SELECT count(*) FROM ${follows} f JOIN ${users} u ON u.id = f.followee_id
        WHERE f.follower_id = ${userId} AND u.banned = false)::int AS following
  `);
  return row ?? { followers: 0, following: 0 };
}

export async function followCounts(userId: number): Promise<FollowCounts> {
  const cached = followCountsCache.get(userId);
  if (cached && cached.expiresAt > Date.now()) return cached.counts;
  const pending = followCountsPending.get(userId);
  if (pending) return pending;
  const flight = loadFollowCounts(userId)
    .then((counts) => {
      followCountsCache.delete(userId);
      if (followCountsCache.size >= MAX_FOLLOW_COUNTS) {
        followCountsCache.delete(followCountsCache.keys().next().value!);
      }
      followCountsCache.set(userId, { counts, expiresAt: Date.now() + FOLLOW_COUNT_TTL });
      return counts;
    })
    .finally(() => followCountsPending.delete(userId));
  followCountsPending.set(userId, flight);
  return flight;
}

const forgetFollowCounts = (...ids: number[]) => {
  for (const id of ids) followCountsCache.delete(id);
};

export const followerCount = async (userId: number): Promise<number> => (await followCounts(userId)).followers;
export const followingCount = async (userId: number): Promise<number> => (await followCounts(userId)).following;
export const isFollowing = (followerId: number, followeeId: number): Promise<boolean> =>
  found(
    db
      .select({ one: sql`1` })
      .from(follows)
      .where(and(eq(follows.followerId, followerId), eq(follows.followeeId, followeeId)))
      .limit(1)
  );

export type FollowState = { following: boolean; followsYou: boolean };
export async function followState(viewerId: number, userId: number): Promise<FollowState> {
  const rows = await db
    .select({ followerId: follows.followerId, followeeId: follows.followeeId })
    .from(follows)
    .where(
      or(
        and(eq(follows.followerId, viewerId), eq(follows.followeeId, userId)),
        and(eq(follows.followerId, userId), eq(follows.followeeId, viewerId))
      )
    );
  return {
    following: rows.some((row) => row.followerId === viewerId && row.followeeId === userId),
    followsYou: rows.some((row) => row.followerId === userId && row.followeeId === viewerId),
  };
}

export type ProfileCounts = {
  followers: number;
  following: number;
  shouts: number;
  loved: number;
  journals: number;
};

export async function profileCounts(userId: number): Promise<ProfileCounts> {
  const [row] = await db.execute<ProfileCounts>(sql`
    SELECT
      (SELECT count(*) FROM ${follows} f JOIN ${users} u ON u.id = f.follower_id
        WHERE f.followee_id = ${userId} AND u.banned = false)::int AS followers,
      (SELECT count(*) FROM ${follows} f JOIN ${users} u ON u.id = f.followee_id
        WHERE f.follower_id = ${userId} AND u.banned = false)::int AS following,
      (SELECT count(*) FROM ${shouts}
        WHERE target_type = 'user' AND target_id = ${userId})::int AS shouts,
      (SELECT count(*) FROM ${lovedTracks} WHERE user_id = ${userId})::int AS loved,
      (SELECT count(*) FROM ${journals} WHERE user_id = ${userId})::int AS journals
  `);
  return row ?? { followers: 0, following: 0, shouts: 0, loved: 0, journals: 0 };
}
export const hasBlocked = (blockerId: number, blockedId: number): Promise<boolean> =>
  found(
    db
      .select({ one: sql`1` })
      .from(blocks)
      .where(and(eq(blocks.blockerId, blockerId), eq(blocks.blockedId, blockedId)))
      .limit(1)
  );

// False when they were followed already.
export async function follow(followerId: number, followeeId: number): Promise<boolean> {
  const added = await found(
    db
      .insert(follows)
      .values({ followerId, followeeId, createdAt: now() })
      .onConflictDoNothing()
      .returning({ id: follows.followeeId })
  );
  if (added) forgetFollowCounts(followerId, followeeId);
  return added;
}
export async function unfollow(followerId: number, followeeId: number): Promise<void> {
  await db.delete(follows).where(and(eq(follows.followerId, followerId), eq(follows.followeeId, followeeId)));
  forgetFollowCounts(followerId, followeeId);
}

export async function followersWatchingListening(followeeIds: number[], viewerIds: number[], profileChanged: boolean) {
  const rows = await db
    .selectDistinct({ id: follows.followerId })
    .from(follows)
    .innerJoin(users, eq(users.id, follows.followeeId))
    .where(
      and(
        inArray(follows.followeeId, followeeIds),
        inArray(follows.followerId, viewerIds),
        profileChanged ? undefined : openListener()
      )
    );
  return rows.map(({ id }) => id);
}

const followingList = (userId: number) =>
  db
    .select(publicCols)
    .from(follows)
    .innerJoin(users, eq(users.id, follows.followeeId))
    .where(and(eq(follows.followerId, userId), eq(users.banned, false)))
    .orderBy(desc(follows.createdAt), follows.followeeId)
    .$dynamic();
const followerList = (userId: number) =>
  db
    .select(publicCols)
    .from(follows)
    .innerJoin(users, eq(users.id, follows.followerId))
    .where(and(eq(follows.followeeId, userId), eq(users.banned, false)))
    .orderBy(desc(follows.createdAt), follows.followerId)
    .$dynamic();

const lastPlayQuery = () =>
  db
    .select({
      title: tracks.title,
      artist: artists.name,
      playedAt: userLastScrobbles.playedAt,
    })
    .from(userLastScrobbles)
    .innerJoin(tracks, eq(tracks.id, userLastScrobbles.trackId))
    .innerJoin(artists, eq(artists.id, userLastScrobbles.artistId))
    .where(and(eq(userLastScrobbles.userId, users.id), openListener()))
    .as("last_play");

type PersonRow = PublicUser & {
  privateListening: boolean;
  playcount: number;
  isFollowing: boolean;
  lastTitle: string | null;
  lastArtist: string | null;
  lastPlayedAt: number | null;
};

async function personPage(
  userId: number,
  viewerId: number | undefined,
  following: boolean,
  limit: number,
  offset: number
): Promise<Person[]> {
  const otherId = following ? follows.followeeId : follows.followerId;
  const lastPlay = lastPlayQuery();
  const rows = await db
    .select({
      ...publicCols,
      privateListening: users.privateListening,
      isFollowing: viewerId
        ? sql<boolean>`EXISTS (SELECT 1 FROM ${follows} WHERE ${follows.followerId} = ${viewerId} AND ${follows.followeeId} = ${users.id})`
        : sql<boolean>`false`,
      cosmetics: appearanceCols.cosmetics,
      lastTitle: lastPlay.title,
      lastArtist: lastPlay.artist,
      lastPlayedAt: lastPlay.playedAt,
    })
    .from(follows)
    .innerJoin(users, eq(users.id, otherId))
    .leftJoinLateral(lastPlay, sql`true`)
    .where(and(following ? eq(follows.followerId, userId) : eq(follows.followeeId, userId), eq(users.banned, false)))
    .orderBy(desc(follows.createdAt), otherId)
    .limit(limit)
    .offset(offset);
  const counts = await playcounts(
    rows.filter((row) => !row.privateListening || row.id === viewerId).map((row) => row.id)
  );
  return rows.map((row) => person({ ...row, playcount: counts.get(row.id) ?? 0 }, viewerId));
}

function person(row: PersonRow, viewerId: number | undefined): Person {
  const { privateListening, lastTitle, lastArtist, lastPlayedAt } = row;
  return {
    ...userAppearance(row),
    id: row.id,
    username: row.username,
    realname: row.realname,
    country: row.country,
    image: row.image,
    ...(privateListening && row.id !== viewerId ? {} : { playcount: row.playcount }),
    isFollowing: row.isFollowing,
    lastTrack: lastPlayedAt === null ? null : { title: lastTitle!, artist: lastArtist!, playedAt: lastPlayedAt },
  };
}

export const followingPage = (userId: number, limit: number, offset: number, viewerId?: number): Promise<Person[]> =>
  personPage(userId, viewerId, true, limit, offset);
export const followerPage = (userId: number, limit: number, offset: number, viewerId?: number): Promise<Person[]> =>
  personPage(userId, viewerId, false, limit, offset);
export const followingNamesPage = async (userId: number, limit: number, offset: number): Promise<string[]> =>
  (await followingList(userId).limit(limit).offset(offset)).map((u) => u.username);
export const followerNamesPage = async (userId: number, limit: number, offset: number): Promise<string[]> =>
  (await followerList(userId).limit(limit).offset(offset)).map((u) => u.username);

export async function playcounts(ids: number[]): Promise<Map<number, number>> {
  if (!ids.length) return new Map();
  const rows = await db
    .select({ id: userTracks.userId, c: sql<number>`COALESCE(SUM(${userTracks.plays}), 0)`.mapWith(Number) })
    .from(userTracks)
    .where(inArray(userTracks.userId, ids))
    .groupBy(userTracks.userId);
  return new Map(rows.map((r) => [r.id, r.c]));
}

type LastTrack = NonNullable<Person["lastTrack"]>;
export async function lastTracks(ids: number[]): Promise<Map<number, LastTrack>> {
  if (!ids.length) return new Map();
  const rows = await db
    .select({ id: users.id, title: tracks.title, artist: artists.name, playedAt: userLastScrobbles.playedAt })
    .from(users)
    .innerJoin(userLastScrobbles, eq(userLastScrobbles.userId, users.id))
    .innerJoin(tracks, eq(tracks.id, userLastScrobbles.trackId))
    .innerJoin(artists, eq(artists.id, userLastScrobbles.artistId))
    .where(and(inArray(users.id, ids), openListener()));
  return new Map(rows.map(({ id, ...t }) => [id, t]));
}

export async function firstPlay(userId: number, artistId: number): Promise<number | null> {
  const credited = db
    .select({ id: trackArtists.trackId })
    .from(trackArtists)
    .where(eq(trackArtists.artistId, artistId));
  const row = await first(
    db
      .select({ t: min(scrobbles.playedAt) })
      .from(scrobbles)
      .where(
        and(
          eq(scrobbles.userId, userId),
          or(eq(scrobbles.artistId, artistId), sql`${scrobbles.trackId} = ANY(ARRAY${credited})`)
        )
      )
  );
  return row?.t ?? null;
}

export const journalCount = (userId: number): Promise<number> =>
  total(db.select({ c: count() }).from(journals).where(eq(journals.userId, userId)));

// For selects that join `tracks`.
export const lovedCount = (userId: number): Promise<number> =>
  total(db.select({ c: count() }).from(lovedTracks).where(eq(lovedTracks.userId, userId)));

export async function lovedTracksOf(
  userId: number,
  viewerId: number | undefined,
  limit: number,
  offset: number
): Promise<LovedTrack[]> {
  const l = alias(lovedTracks, "l");
  const page = await db
    .select({
      id: tracks.id,
      title: tracks.title,
      duration: tracks.duration,
      artist: artists.name,
      album: albums.title,
      image: trackImage(),
      lovedAt: l.createdAt,
    })
    .from(l)
    .innerJoin(tracks, eq(tracks.id, l.trackId))
    .innerJoin(artists, eq(artists.id, tracks.artistId))
    .leftJoin(albums, eq(albums.id, tracks.albumId))
    .where(eq(l.userId, userId))
    .orderBy(desc(l.createdAt))
    .limit(limit)
    .offset(offset);
  return withLoved(page, viewerId, "id");
}

export async function tagsUsedCount(userId: number): Promise<number> {
  const [row] = await db
    .select({ total: countDistinct(taggings.tagId) })
    .from(taggings)
    .where(eq(taggings.userId, userId));
  return row.total;
}

export async function tagsUsedBy(
  userId: number,
  limit: number,
  offset: number
): Promise<{ items: TagCount[]; total: number }> {
  const uses = count().as("tag_use_count");
  const usage = db
    .select({ tagId: taggings.tagId, count: uses })
    .from(taggings)
    .where(eq(taggings.userId, userId))
    .groupBy(taggings.tagId)
    .as("usage");
  const rows = await db
    .select({
      name: tags.name,
      count: usage.count,
      total: sql<number>`count(*) over ()`.mapWith(Number).as("tag_total"),
    })
    .from(usage)
    .innerJoin(tags, eq(tags.id, usage.tagId))
    .orderBy(desc(sql`"usage".${sql.identifier(uses.fieldAlias)}`), tags.name, tags.id)
    .limit(limit)
    .offset(offset);
  return {
    items: rows.map(({ total: _, ...item }) => item),
    total: rows[0]?.total ?? (offset === 0 ? 0 : await tagsUsedCount(userId)),
  };
}

export async function taggedBy(userId: number, tagId: number, limit: number, offset: number) {
  const filter = and(eq(taggings.userId, userId), eq(taggings.tagId, tagId));
  const page = db
    .$with("tagged_page")
    .as(
      db
        .select({ itemType: taggings.itemType, itemId: taggings.itemId, createdAt: taggings.createdAt })
        .from(taggings)
        .where(filter)
        .orderBy(desc(taggings.createdAt), taggings.itemType, taggings.itemId)
        .limit(limit)
        .offset(offset)
    );
  const artist = alias(artists, "item_artist");
  const rows = db
    .with(page)
    .select({
      type: page.itemType,
      id: page.itemId,
      name: sql<string | null>`COALESCE(${artists.name}, ${albums.title}, ${tracks.title})`,
      artist: artist.name,
    })
    .from(page)
    .leftJoin(artists, and(eq(page.itemType, "artist"), eq(artists.id, page.itemId)))
    .leftJoin(albums, and(eq(page.itemType, "album"), eq(albums.id, page.itemId)))
    .leftJoin(tracks, and(eq(page.itemType, "track"), eq(tracks.id, page.itemId)))
    .leftJoin(artist, eq(artist.id, sql`COALESCE(${albums.artistId}, ${tracks.artistId})`))
    .orderBy(desc(page.createdAt), page.itemType, page.itemId);
  const [total, items]: [number, TaggedItem[]] = await Promise.all([db.$count(taggings, filter), rows]);
  return { items, total };
}
