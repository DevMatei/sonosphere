import { localDay, type Zone } from "../time";
import type { Viewer } from "../http";
import * as listening from "../listening/repo";
import { currentStreak } from "../listening/service";
import { obsessionsOf } from "../obsessions/repo";
import { taste } from "../recommend/service";
import { getJson, setJson } from "../kv";
import { now } from "../util";
import * as repo from "./repo";
import { appearanceFor } from "./appearance";
import { canSee, canSeeCharts } from "./service";
import type { Person, ProfileCore, ProfileDetails, PublicUser, UserArtistLibrary, WeekCount } from "../../shared/users";
import type { UserAppearance } from "../../shared/username-fonts";

const HEADER_CACHE_MS = 60_000;

type ProfileHeader = Pick<
  ProfileCore,
  | "playcount"
  | "artistCount"
  | "albumCount"
  | "trackCount"
  | "lovedCount"
  | "followers"
  | "following"
  | "shoutCount"
  | "journalCount"
> &
  UserAppearance;

async function profileHeader(u: repo.User, open: boolean): Promise<ProfileHeader> {
  const key = `profile-header:${u.id}:${open ? "open" : "locked"}`;
  const cached = await getJson<ProfileHeader>(key);
  if (cached) return cached;
  const [stats, counts, appearance] = await Promise.all([
    open ? listening.counts({ userId: u.id }) : { playcount: 0, artists: 0, albums: 0, tracks: 0 },
    repo.profileCounts(u.id),
    appearanceFor(u.id),
  ]);
  const header: ProfileHeader = {
    playcount: stats.playcount,
    artistCount: stats.artists,
    albumCount: stats.albums,
    trackCount: stats.tracks,
    lovedCount: open ? counts.loved : 0,
    followers: counts.followers,
    following: counts.following,
    shoutCount: counts.shouts,
    journalCount: counts.journals,
    ...appearance,
  };
  await setJson(key, header, HEADER_CACHE_MS);
  return header;
}

export async function profileCore(u: repo.User, viewer: Viewer | null): Promise<ProfileCore> {
  const visible = canSee(u, viewer);
  const open = canSeeCharts(u, viewer);
  const [header, follow, nowPlaying, blocked] = await Promise.all([
    profileHeader(u, open),
    viewer ? repo.followState(viewer.id, u.id) : undefined,
    visible ? listening.nowPlaying(u.id, viewer?.id) : null,
    viewer ? repo.hasBlocked(viewer.id, u.id) : false,
  ]);
  return {
    ...repo.publicUser(u),
    ...header,
    banner: u.bannerId,
    about: u.about,
    pronouns: u.pronouns,
    links: storedProfileLinks(u.profileLinks),
    registeredAt: u.registeredAt,
    hidden: !visible,
    locked: !open,
    shoutsEnabled: u.shoutsEnabled,
    isFollowing: !!follow?.following,
    followsYou: !!follow?.followsYou,
    nowPlaying,
    blocked: !!blocked,
    suspended: u.suspended,
    banned: u.banned,
  };
}

const PROFILE_CACHE_MS = 3 * 60_000;

async function cachedStreak(userId: number, z: Zone): Promise<number> {
  const day = localDay(z).toISOString().slice(0, 10);
  const key = `profile-streak:${userId}:${day}:${z.name ?? "offset"}:${z.minutes}`;
  const cached = await getJson<number>(key);
  if (cached !== null) return cached;
  const streak = await currentStreak(userId, z);
  await setJson(key, streak, PROFILE_CACHE_MS);
  return streak;
}

export async function profileDetails(
  u: repo.User,
  viewer: Viewer | null,
  z: Zone,
  overview: boolean
): Promise<ProfileDetails> {
  const open = canSeeCharts(u, viewer);
  const [streak, tasteMatch, obsessions] = await Promise.all([
    open ? cachedStreak(u.id, z) : 0,
    overview && open && viewer && viewer.id !== u.id ? taste(viewer.id, u.id) : null,
    overview ? obsessionsOf(u.id, viewer?.id, 1) : [],
  ]);
  return { streak, taste: tasteMatch, obsession: obsessions[0] ?? null };
}

// Private listeners appear without their play count.
export async function people(list: PublicUser[], viewerId: number | undefined): Promise<Person[]> {
  const ids = list.map((p) => p.id);
  const [shut, plays, followed, last] = await Promise.all([
    repo.privateAmong(ids.filter((id) => id !== viewerId)),
    repo.playcounts(ids),
    viewerId ? repo.followedAmong(viewerId, ids) : new Set<number>(),
    repo.lastTracks(ids),
  ]);
  return list.map((p) => ({
    ...p,
    ...(shut.has(p.id) ? {} : { playcount: plays.get(p.id) ?? 0 }),
    isFollowing: followed.has(p.id),
    lastTrack: last.get(p.id) ?? null,
  }));
}

// Weeks run Monday to Sunday; the epoch fell on a Thursday.
const WEEK = 604800;
const THURSDAY = 259200;

async function trend(scope: listening.Scope, weeks: number): Promise<WeekCount[]> {
  const end = Math.floor((now() + THURSDAY) / WEEK);
  const firstWeek = end - weeks + 1;
  const series = await listening.series({ ...scope, from: firstWeek * WEEK - THURSDAY }, "week");
  const rows = new Map(series.map((r) => [Number(r.k), r.c]));
  return Array.from({ length: weeks }, (_, i) => ({
    start: (firstWeek + i) * WEEK - THURSDAY,
    count: rows.get(firstWeek + i) || 0,
  }));
}

export async function artistLibrary(
  u: repo.User,
  a: { id: number; name: string; imageId: string | null },
  viewerId: number | undefined
): Promise<UserArtistLibrary> {
  const scope: listening.Scope = { userId: u.id, artistId: a.id, viewerId };
  return {
    artist: { id: a.id, name: a.name, image: a.imageId },
    counts: await listening.counts(scope),
    first: await repo.firstPlay(u.id, a.id),
    tracks: (await listening.topTracks(scope, 50)).items,
    albums: (await listening.topAlbums(scope, 12)).items,
    trend: await trend(scope, 52),
  };
}
import { storedProfileLinks } from "../../shared/profile-links";
