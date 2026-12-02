import * as Sentry from "@sentry/bun";
import { withLoved } from "../listening/loved";
import { chartEligible } from "../listening/ranking";
import { and, count, countDistinct, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { trackImage } from "../catalog/art";
import { db } from "../db/client";
import { exclusive, getJson, setJson } from "../kv";
import { HttpError } from "../http";
import {
  albums,
  artists,
  follows,
  lovedTracks,
  scrobbles,
  tags,
  tracks,
  userArtists,
  userTracks,
  users,
} from "../db/schema";
import { listEvents } from "../events/repo";
import { openListener, publicCols, publicUser } from "../users/repo";
import { withCosmetics } from "../users/appearance";
import { now } from "../util";
import type { EventSummary } from "../../shared/events";
import {
  LEADER_PERIODS,
  type ChartTag,
  type FanEntry,
  type FriendLove,
  type Home,
  type Leader,
  type LeaderBoard,
  type Leaderboard,
  type LeaderPage,
  type LeaderPeriod,
  type ListenerEntry,
  type SiteTotals,
} from "../../shared/home";
import type { TagCount } from "../../shared/tags";
import type { Paging, PublicUser } from "../../shared/users";

const total = async (rows: PromiseLike<{ c: number }[]>) => (await rows)[0]?.c ?? 0;

export async function weekTotals(userId: number, since: number, previous: number): Promise<NonNullable<Home["week"]>> {
  const key = `home:week:${userId}`;
  const cached = await getJson<NonNullable<Home["week"]>>(key);
  if (cached) return cached;

  const compute = async () => {
    const [totals] = await db
      .select({
        now: sql`count(*) filter (where ${scrobbles.playedAt} >= ${since})`.mapWith(Number),
        before: sql`count(*) filter (where ${scrobbles.playedAt} < ${since})`.mapWith(Number),
      })
      .from(scrobbles)
      .where(and(eq(scrobbles.userId, userId), gte(scrobbles.playedAt, previous)));
    await setJson(key, totals, 60_000);
    return totals;
  };
  const result = await exclusive(key, 5_000, async () => (await getJson<NonNullable<Home["week"]>>(key)) ?? compute());
  if (result) return result;
  await Bun.sleep(100);
  return (await getJson<NonNullable<Home["week"]>>(key)) ?? compute();
}

const usedTag = sql`${tags.useCount} > 0`;

export function tagChart(limit: number, offset: number): Promise<ChartTag[]> {
  return db
    .select({ name: tags.name, count: tags.useCount, taggers: tags.taggers })
    .from(tags)
    .where(usedTag)
    .orderBy(desc(tags.useCount), tags.id)
    .limit(limit)
    .offset(offset);
}

export const usedTagCount = (): Promise<number> => total(db.select({ c: count() }).from(tags).where(usedTag));

export const popularTags = (limit: number): Promise<TagCount[]> =>
  db
    .select({ name: tags.name, count: tags.useCount })
    .from(tags)
    .where(usedTag)
    .orderBy(desc(tags.useCount), tags.id)
    .limit(limit);

export const upcomingEvents = (from: number, viewerId: number | undefined, limit: number): Promise<EventSummary[]> =>
  listEvents({ from }, viewerId, "asc", limit);

const SITE_TOTALS_KEY = "site-totals:v2";
const SITE_TOTALS_FRESH = 30 * 60_000;
const SITE_TOTALS_TTL = 24 * 60 * 60_000;
type CachedSiteTotals = { totals: SiteTotals; refreshedAt: number };
type TotalsRefresh = { stale?: SiteTotals; promise: Promise<SiteTotals> };
let refreshingTotals: TotalsRefresh | undefined;
const inFlightTotals = (): TotalsRefresh | undefined => refreshingTotals;

async function refreshSiteTotals(): Promise<SiteTotals> {
  // A negative reltuples means the table has never been analyzed; count exactly until statistics exist.
  const [totals] = await db.execute<SiteTotals>(sql`
    SELECT
      COALESCE(
        (SELECT reltuples::bigint FROM pg_catalog.pg_class WHERE oid = 'scrobbles'::regclass AND reltuples >= 0),
        (SELECT count(*) FROM ${scrobbles})
      ) AS scrobbles,
      COALESCE(
        (SELECT reltuples::bigint FROM pg_catalog.pg_class WHERE oid = 'users'::regclass AND reltuples >= 0),
        (SELECT count(*) FROM ${users})
      ) AS users,
      COALESCE(
        (SELECT reltuples::bigint FROM pg_catalog.pg_class WHERE oid = 'artists'::regclass AND reltuples >= 0),
        (SELECT count(*) FROM ${artists})
      ) AS artists,
      COALESCE(
        (SELECT reltuples::bigint FROM pg_catalog.pg_class WHERE oid = 'tracks'::regclass AND reltuples >= 0),
        (SELECT count(*) FROM ${tracks})
      ) AS tracks
  `);
  await setJson(SITE_TOTALS_KEY, { totals, refreshedAt: Date.now() }, SITE_TOTALS_TTL);
  return totals;
}

export async function siteTotals(): Promise<SiteTotals> {
  const active = inFlightTotals();
  if (active) return active.stale ?? active.promise;

  const cached = await getJson<CachedSiteTotals>(SITE_TOTALS_KEY);
  if (cached && Date.now() - cached.refreshedAt < SITE_TOTALS_FRESH) return cached.totals;

  const started = inFlightTotals();
  if (started) return started.stale ?? started.promise;

  const promise = refreshSiteTotals().finally(() => {
    refreshingTotals = undefined;
  });
  refreshingTotals = { stale: cached?.totals, promise };
  if (!cached) return promise;

  void promise.catch((error) => Sentry.captureException(error));
  return cached.totals;
}

const LEADERS = 5;
const LEADER_ROWS = 500;
const ranked = () => and(openListener(), chartEligible());
// Tracks of unknown length count as three and a half minutes, as in listening reports.
const length = sql`CASE WHEN ${tracks.duration} > 0 THEN ${tracks.duration} ELSE 210 END`;

/** Plays, distinct artists and seconds per listener: from the log for a window, from the tallies for all time. */
function perListener(from: number) {
  if (from) {
    return db
      .select({
        userId: scrobbles.userId,
        plays: count().as("plays"),
        artists: countDistinct(scrobbles.artistId).as("artists"),
        seconds: sql<number>`SUM(${length})`.mapWith(Number).as("seconds"),
      })
      .from(scrobbles)
      .innerJoin(tracks, eq(tracks.id, scrobbles.trackId))
      .where(gte(scrobbles.playedAt, from))
      .groupBy(scrobbles.userId)
      .as("t");
  }
  const byArtist = db
    .select({
      userId: userArtists.userId,
      artists: count().as("artists"),
    })
    .from(userArtists)
    .groupBy(userArtists.userId)
    .as("a");
  const byTrack = db
    .select({
      userId: userTracks.userId,
      plays: sql<number>`SUM(${userTracks.plays})`.mapWith(Number).as("plays"),
      seconds: sql<number>`SUM(${userTracks.plays}::bigint * ${length})`.mapWith(Number).as("seconds"),
    })
    .from(userTracks)
    .innerJoin(tracks, eq(tracks.id, userTracks.trackId))
    .groupBy(userTracks.userId)
    .as("s");
  return db
    .select({
      userId: byArtist.userId,
      plays: sql<number>`COALESCE(${byTrack.plays}, 0)`.mapWith(Number).as("plays"),
      artists: byArtist.artists,
      seconds: sql<number>`COALESCE(${byTrack.seconds}, 0)`.mapWith(Number).as("seconds"),
    })
    .from(byArtist)
    .leftJoin(byTrack, eq(byTrack.userId, byArtist.userId))
    .as("t");
}

type Metric = "seconds" | "plays" | "artists";
type Listener = Omit<ListenerEntry, "value">;

// Private listening contributes to aggregate totals but never to named rankings.
async function listenerStandings(from: number) {
  const t = perListener(from);
  // PostgreSQL materializes this multiply referenced CTE, sharing the tally scan across all three rankings.
  const stats = db.$with("listener_stats").as(
    db
      .select({
        userId: t.userId,
        seconds: t.seconds,
        plays: t.plays,
        artists: t.artists,
        open: sql<boolean>`${openListener()}`.as("open"),
      })
      .from(t)
      .innerJoin(users, eq(users.id, t.userId))
      .where(chartEligible())
  );
  const rankedRows = (metric: Metric) =>
    db
      .select({ userId: stats.userId, seconds: stats.seconds, plays: stats.plays, artists: stats.artists })
      .from(stats)
      .where(sql`${stats.open}`)
      .orderBy(desc(stats[metric]), stats.userId)
      .limit(LEADER_ROWS);
  const leaders = rankedRows("seconds").union(rankedRows("plays")).union(rankedRows("artists")).as("leaders");
  const totals = db
    .select({
      seconds: sql<number>`COALESCE(SUM(${stats.seconds}), 0)`.mapWith(Number).as("all_seconds"),
      plays: sql<number>`COALESCE(SUM(${stats.plays}), 0)`.mapWith(Number).as("all_plays"),
      listeners: count().as("listeners"),
    })
    .from(stats)
    .as("totals");
  const rows = await db
    .with(stats)
    .select({
      totals: { seconds: totals.seconds, plays: totals.plays, listeners: totals.listeners },
      user: publicCols,
      seconds: leaders.seconds,
      plays: leaders.plays,
      artists: leaders.artists,
    })
    .from(totals)
    .leftJoin(leaders, sql`true`)
    .leftJoin(users, eq(users.id, leaders.userId));
  return {
    totals: rows[0].totals,
    listeners: rows.flatMap(({ user, seconds, plays, artists }): Listener[] =>
      user ? [{ ...publicUser(user), seconds, plays, artists }] : []
    ),
  };
}

async function loveBoard(from: number): Promise<Leader[]> {
  const loves = count().as("loves");
  const rows = await withCosmetics(
    await db
      .select({ ...publicCols, value: loves })
      .from(lovedTracks)
      .innerJoin(users, eq(users.id, lovedTracks.userId))
      .where(and(ranked(), gte(lovedTracks.createdAt, from)))
      .groupBy(users.id)
      .orderBy(desc(loves), users.id)
      .limit(LEADER_ROWS)
  );
  return rows.map((row) => ({ ...publicUser(row), value: row.value }));
}

/** Each open listener's most played artist, the biggest such devotion first, with its share of their plays. */
async function devotedBoard(from: number, userIds?: number[]): Promise<FanEntry[]> {
  const pairs = from
    ? db
        .select({ userId: scrobbles.userId, artistId: scrobbles.artistId, n: count().as("n") })
        .from(scrobbles)
        .innerJoin(users, eq(users.id, scrobbles.userId))
        .where(and(ranked(), gte(scrobbles.playedAt, from), inArray(scrobbles.userId, userIds ?? [])))
        .groupBy(scrobbles.userId, scrobbles.artistId)
        .as("p")
    : db
        .select({
          userId: userArtists.userId,
          artistId: userArtists.artistId,
          n: sql<number>`${userArtists.plays}`.as("n"),
        })
        .from(userArtists)
        .innerJoin(users, eq(users.id, userArtists.userId))
        .where(ranked())
        .as("p");
  const best = db
    .selectDistinctOn([pairs.userId], {
      userId: pairs.userId,
      artistId: pairs.artistId,
      n: pairs.n,
    })
    .from(pairs)
    .orderBy(pairs.userId, desc(pairs.n), pairs.artistId)
    .as("b");
  const rows = await db
    .select({ ...publicCols, value: best.n, artist: artists.name })
    .from(best)
    .innerJoin(users, eq(users.id, best.userId))
    .innerJoin(artists, eq(artists.id, best.artistId))
    .orderBy(desc(best.n), best.userId)
    .limit(LEADER_ROWS);
  const ids = rows.map((row) => row.id);
  if (!ids.length) return [];

  const totalRows = await devotionTotals(from, ids);
  const decorated = await withCosmetics(rows);
  const totals = new Map(totalRows.map((row) => [row.userId, row.plays]));
  return decorated.map((row) => {
    const value = Number(row.value);
    const plays = totals.get(row.id) ?? value;
    return { ...publicUser(row), value, artist: row.artist, share: value / (plays || 1) };
  });
}

function devotionTotals(from: number, ids: number[]) {
  if (from) {
    return db
      .select({ userId: scrobbles.userId, plays: count() })
      .from(scrobbles)
      .where(and(inArray(scrobbles.userId, ids), gte(scrobbles.playedAt, from)))
      .groupBy(scrobbles.userId);
  }

  const trackPlays = db
    .select({ userId: userTracks.userId, trackTotal: sql<number>`SUM(${userTracks.plays})`.as("track_total") })
    .from(userTracks)
    .where(inArray(userTracks.userId, ids))
    .groupBy(userTracks.userId)
    .as("track_plays");
  const artistPlays = db
    .select({ userId: userArtists.userId, artistTotal: sql<number>`SUM(${userArtists.plays})`.as("artist_total") })
    .from(userArtists)
    .where(inArray(userArtists.userId, ids))
    .groupBy(userArtists.userId)
    .as("artist_plays");
  return db
    .select({
      userId: users.id,
      plays: sql<number>`COALESCE(${trackPlays.trackTotal}, ${artistPlays.artistTotal}, 0)`.mapWith(Number),
    })
    .from(users)
    .leftJoin(trackPlays, eq(trackPlays.userId, users.id))
    .leftJoin(artistPlays, eq(artistPlays.userId, users.id))
    .where(inArray(users.id, ids));
}

const LEADER_DAYS: Record<LeaderPeriod, number> = { "7day": 7, "1month": 30, "12month": 365, overall: 0 };
const since = (period: LeaderPeriod) => (LEADER_DAYS[period] ? now() - LEADER_DAYS[period] * 86400 : 0);

type Standings = {
  totals: Leaderboard["totals"];
  listeners: Record<Metric, ListenerEntry[]>;
  fans: FanEntry[];
  loves: Leader[];
};

function rankListeners(list: Listener[], metric: Metric): ListenerEntry[] {
  return list
    .map((listener) => ({ ...listener, value: listener[metric] }))
    .sort((a, b) => b.value - a.value || a.id - b.id)
    .slice(0, LEADER_ROWS);
}

const building = new Map<LeaderPeriod, Promise<Standings | null>>();
const STANDINGS_TTL = 600_000;
// All-time ranks scan the tally tables, so they can age longer than the windowed boards.
const ALL_TIME_TTL = 60 * 60_000;
const BUILD_LEASE = 5_000;

async function buildStandings(period: LeaderPeriod, key: string): Promise<Standings> {
  const from = since(period);
  const listener = listenerStandings(from);
  // Windowed devotion only ranks listeners the standing already found, so the scan is bounded.
  const fans = from
    ? listener.then(({ listeners }) =>
        devotedBoard(
          from,
          listeners.map((entry) => entry.id)
        )
      )
    : devotedBoard(from);
  const queries = [listener, fans, loveBoard(from)] as const;
  try {
    const [{ totals, listeners }, fans, loves] = await Promise.all(queries);
    const out: Standings = {
      totals,
      listeners: {
        seconds: rankListeners(listeners, "seconds"),
        plays: rankListeners(listeners, "plays"),
        artists: rankListeners(listeners, "artists"),
      },
      fans,
      loves,
    };
    await setJson(key, out, period === "overall" ? ALL_TIME_TTL : STANDINGS_TTL);
    return out;
  } catch (error) {
    // Keep the lease until sibling scans finish, even if one scan fails first.
    await Promise.allSettled(queries);
    throw error;
  }
}

async function loadStandings(period: LeaderPeriod): Promise<Standings | null> {
  const key = `leaderboards:v3:${period}`;
  const cached = await getJson<Standings>(key);
  if (cached) return cached;

  const result = await exclusive(key, BUILD_LEASE, async () => {
    return (await getJson<Standings>(key)) ?? buildStandings(period, key);
  });
  return result ?? getJson<Standings>(key);
}

// One scan of a whole window of plays serves every board and page; ten minutes old is fresh enough, an hour for all-time.
function prepareStandings(period: LeaderPeriod): Promise<Standings | null> {
  let pending = building.get(period);
  if (!pending) {
    pending = loadStandings(period).finally(() => building.delete(period));
    building.set(period, pending);
  }
  return pending;
}

async function standings(period: LeaderPeriod): Promise<Standings> {
  const result = await prepareStandings(period);
  if (!result) throw new HttpError(503, "leaderboardWarming", 2);
  return result;
}

const WARM_CONCURRENCY = 2;

export async function warmStandings() {
  let next = 0;
  const worker = async () => {
    while (next < LEADER_PERIODS.length) {
      await prepareStandings(LEADER_PERIODS[next++]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(WARM_CONCURRENCY, LEADER_PERIODS.length) }, worker));
}

export async function leaderboard(period: LeaderPeriod): Promise<Leaderboard> {
  const s = await standings(period);
  const top = (metric: Metric) => s.listeners[metric].slice(0, LEADERS);
  return {
    period,
    totals: s.totals,
    seconds: top("seconds"),
    plays: top("plays"),
    artists: top("artists"),
    loves: s.loves.slice(0, LEADERS),
    devoted: s.fans.slice(0, LEADERS),
  };
}

const LISTENER_METRIC: Record<"hours" | "scrobbles" | "artists", Metric> = {
  hours: "seconds",
  scrobbles: "plays",
  artists: "artists",
};

export async function leaderPage(board: LeaderBoard, period: LeaderPeriod, pg: Paging): Promise<LeaderPage> {
  const s = await standings(period);
  function page<T>(items: T[]) {
    return { period, ...pg, total: items.length, items: items.slice(pg.offset, pg.offset + pg.limit) };
  }
  if (board === "fans") return { board, ...page(s.fans) };
  if (board === "loves") return { board, ...page(s.loves) };
  return { board, ...page(s.listeners[LISTENER_METRIC[board]]) };
}

export const FOLLOWEES = 100;

export const openFollowees = async (userId: number): Promise<PublicUser[]> =>
  withCosmetics(
    await db
      .select(publicCols)
      .from(follows)
      .innerJoin(users, eq(users.id, follows.followeeId))
      .where(and(eq(follows.followerId, userId), openListener()))
      .orderBy(desc(follows.createdAt), follows.followeeId)
      .limit(FOLLOWEES)
  );

const FRIEND_LOVE_DAYS = 30;

export async function friendLoves(userId: number, limit: number): Promise<FriendLove[]> {
  const loves = db
    .select({ trackId: lovedTracks.trackId, lovedAt: lovedTracks.createdAt })
    .from(lovedTracks)
    .where(
      and(eq(lovedTracks.userId, follows.followeeId), gte(lovedTracks.createdAt, now() - FRIEND_LOVE_DAYS * 86400))
    )
    .orderBy(desc(lovedTracks.createdAt), desc(lovedTracks.trackId))
    .limit(limit)
    .as("followee_loves");
  const picked = db.$with("friend_loves_page").as(
    db
      .select({ userId: follows.followeeId, trackId: loves.trackId, lovedAt: loves.lovedAt })
      .from(follows)
      .innerJoin(users, eq(users.id, follows.followeeId))
      .innerJoinLateral(loves, sql`true`)
      .where(and(eq(follows.followerId, userId), eq(users.privateListening, false), eq(users.banned, false)))
      .orderBy(desc(loves.lovedAt), desc(follows.followeeId), desc(loves.trackId))
      .limit(limit)
  );
  const page = await db
    .with(picked)
    .select({
      id: tracks.id,
      title: tracks.title,
      duration: tracks.duration,
      artist: artists.name,
      album: albums.title,
      image: trackImage(),
      lovedAt: picked.lovedAt,
      user: users.username,
      userImage: users.imageId,
    })
    .from(picked)
    .innerJoin(users, eq(users.id, picked.userId))
    .innerJoin(tracks, eq(tracks.id, picked.trackId))
    .innerJoin(artists, eq(artists.id, tracks.artistId))
    .leftJoin(albums, eq(albums.id, tracks.albumId))
    .orderBy(desc(picked.lovedAt), desc(picked.userId), desc(picked.trackId));
  return withLoved(page, userId, "id");
}
