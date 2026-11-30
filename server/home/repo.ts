import * as Sentry from "@sentry/bun";
import { and, asc, count, countDistinct, desc, eq, exists, gt, gte, inArray, sql } from "drizzle-orm";
import { trackImage } from "../catalog/art";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../db/client";
import { exclusive, getJson, setJson } from "../kv";
import { fail } from "../http";
import { flag } from "../db/dialect";
import {
  albums,
  artists,
  eventArtists,
  eventAttendance,
  events,
  follows,
  lovedTracks,
  scrobbles,
  taggings,
  tags,
  tracks,
  userArtists,
  userTracks,
  users,
} from "../db/schema";
import { openListener, publicCols, publicUser } from "../users/repo";
import { withCosmetics } from "../users/appearance";
import { now } from "../util";
import type { EventSummary } from "../../shared/events";
import type {
  ChartTag,
  FanEntry,
  FriendLove,
  Home,
  Leader,
  LeaderBoard,
  Leaderboard,
  LeaderPage,
  LeaderPeriod,
  ListenerEntry,
  SiteTotals,
} from "../../shared/home";
import type { TagCount } from "../../shared/tags";
import type { Paging, PublicUser } from "../../shared/users";

const total = async (rows: PromiseLike<{ c: number }[]>) => (await rows)[0]?.c ?? 0;

export async function weekTotals(userId: number, since: number, previous: number): Promise<NonNullable<Home["week"]>> {
  const key = `home:week:${userId}`;
  const cached = await getJson<NonNullable<Home["week"]>>(key);
  if (cached) return cached;

  const [totals] = await db
    .select({
      now: sql`count(*) filter (where ${scrobbles.playedAt} >= ${since})`.mapWith(Number),
      before: sql`count(*) filter (where ${scrobbles.playedAt} < ${since})`.mapWith(Number),
    })
    .from(scrobbles)
    .where(and(eq(scrobbles.userId, userId), gte(scrobbles.playedAt, previous)));
  await setJson(key, totals, 60_000);
  return totals;
}

export function tagChart(limit: number, offset: number): Promise<ChartTag[]> {
  const page = db
    .select({ id: tags.id, name: tags.name, count: tags.useCount })
    .from(tags)
    .where(gt(tags.useCount, 0))
    .orderBy(desc(tags.useCount), tags.id)
    .limit(limit)
    .offset(offset)
    .as("tag_page");
  const taggers = db
    .select({ count: countDistinct(taggings.userId) })
    .from(taggings)
    .where(eq(taggings.tagId, page.id));
  return db
    .select({ name: page.name, count: page.count, taggers: sql`(${taggers})`.mapWith(Number) })
    .from(page)
    .orderBy(desc(page.count), page.id);
}

export const usedTagCount = (): Promise<number> =>
  total(db.select({ c: count() }).from(tags).where(gt(tags.useCount, 0)));

export const popularTags = (limit: number): Promise<TagCount[]> =>
  db
    .select({ name: tags.name, count: tags.useCount })
    .from(tags)
    .where(gt(tags.useCount, 0))
    .orderBy(desc(tags.useCount), tags.id)
    .limit(limit);

const headCount = (status: string) => {
  const q = db
    .select({ c: count() })
    .from(eventAttendance)
    .where(and(eq(eventAttendance.eventId, events.id), eq(eventAttendance.status, status)));
  return sql<number>`(${q})`;
};

const answerOf = (viewerId: number) => {
  const q = db
    .select({ status: eventAttendance.status })
    .from(eventAttendance)
    .where(and(eq(eventAttendance.eventId, events.id), eq(eventAttendance.userId, viewerId)));
  return sql<EventSummary["status"]>`(${q})`;
};

const lineupOf = (eventId: number) =>
  db
    .select({ name: artists.name, image: artists.imageId })
    .from(eventArtists)
    .innerJoin(artists, eq(artists.id, eventArtists.artistId))
    .where(eq(eventArtists.eventId, eventId))
    .orderBy(eventArtists.position);

export async function upcomingEvents(
  from: number,
  viewerId: number | undefined,
  limit: number
): Promise<EventSummary[]> {
  const rows = await db
    .select({
      id: events.id,
      title: events.title,
      venue: events.venue,
      city: events.city,
      country: events.country,
      startsAt: events.startsAt,
      timezone: events.timezone,
      timeKnown: events.timeKnown,
      description: events.description,
      url: events.url,
      creator: users.username,
      source: events.source,
      going: headCount("going"),
      interested: headCount("interested"),
      status: answerOf(viewerId || 0),
    })
    .from(events)
    .leftJoin(users, eq(users.id, events.creatorId))
    .where(gte(events.startsAt, from))
    .orderBy(asc(events.startsAt))
    .limit(limit);
  return Promise.all(rows.map(async (e) => ({ ...e, artists: await lineupOf(e.id) })));
}

const SITE_TOTALS_KEY = "site-totals:v2";
const SITE_TOTALS_FRESH = 30 * 60_000;
const SITE_TOTALS_TTL = 24 * 60 * 60_000;
type CachedSiteTotals = { totals: SiteTotals; refreshedAt: number };
let refreshingTotals: Promise<SiteTotals> | undefined;

async function refreshSiteTotals(): Promise<SiteTotals> {
  // A negative reltuples means the table has never been analyzed; count exactly until statistics exist.
  const [totals] = await db.execute<SiteTotals>(sql`
    SELECT
      COALESCE(
        (SELECT reltuples::bigint FROM pg_catalog.pg_class WHERE oid = 'scrobbles'::regclass AND reltuples >= 0),
        (SELECT count(*) FROM ${scrobbles})
      ) AS scrobbles,
      (SELECT count(*) FROM ${users}) AS users,
      (SELECT count(*) FROM ${artists}) AS artists,
      COALESCE(
        (SELECT reltuples::bigint FROM pg_catalog.pg_class WHERE oid = 'tracks'::regclass AND reltuples >= 0),
        (SELECT count(*) FROM ${tracks})
      ) AS tracks
  `);
  await setJson(SITE_TOTALS_KEY, { totals, refreshedAt: Date.now() }, SITE_TOTALS_TTL);
  return totals;
}

export async function siteTotals(): Promise<SiteTotals> {
  const cached = await getJson<CachedSiteTotals>(SITE_TOTALS_KEY);
  if (cached && Date.now() - cached.refreshedAt < SITE_TOTALS_FRESH) return cached.totals;

  if (!refreshingTotals) {
    refreshingTotals = refreshSiteTotals().finally(() => {
      refreshingTotals = undefined;
    });
    if (cached) void refreshingTotals.catch((error) => Sentry.captureException(error));
  }
  return cached?.totals ?? refreshingTotals;
}

const LEADERS = 5;
const LEADER_ROWS = 500;
const ranked = and(openListener(), eq(users.suspended, false));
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
      seconds: sql<number>`SUM(${userTracks.plays} * ${length})`.mapWith(Number).as("seconds"),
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

// Totals cover every listener; only open listeners are ranked.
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
        open: sql<boolean>`${ranked}`.as("open"),
      })
      .from(t)
      .innerJoin(users, eq(users.id, t.userId))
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
      .where(and(ranked, gte(lovedTracks.createdAt, from)))
      .groupBy(users.id)
      .orderBy(desc(loves), users.id)
      .limit(LEADER_ROWS)
  );
  return rows.map((row) => ({ ...publicUser(row), value: row.value }));
}

/** Each open listener's most played artist, the biggest such devotion first, with its share of their plays. */
async function devotedBoard(from: number): Promise<FanEntry[]> {
  const pairs = from
    ? db
        .select({ userId: scrobbles.userId, artistId: scrobbles.artistId, n: count().as("n") })
        .from(scrobbles)
        .where(gte(scrobbles.playedAt, from))
        .groupBy(scrobbles.userId, scrobbles.artistId)
        .as("p")
    : db
        .select({
          userId: userArtists.userId,
          artistId: userArtists.artistId,
          n: sql<number>`${userArtists.plays}`.as("n"),
        })
        .from(userArtists)
        .as("p");
  const best = db
    .selectDistinctOn([pairs.userId], {
      userId: pairs.userId,
      artistId: pairs.artistId,
      n: pairs.n,
      all: sql<number>`SUM(${pairs.n}) OVER (PARTITION BY ${pairs.userId})`.as("all"),
    })
    .from(pairs)
    .innerJoin(users, eq(users.id, pairs.userId))
    .where(ranked)
    .orderBy(pairs.userId, desc(pairs.n), pairs.artistId)
    .as("b");
  const rows = await withCosmetics(
    await db
      .select({ ...publicCols, value: best.n, all: best.all, artist: artists.name })
      .from(best)
      .innerJoin(users, eq(users.id, best.userId))
      .innerJoin(artists, eq(artists.id, best.artistId))
      .orderBy(desc(best.n), best.userId)
      .limit(LEADER_ROWS)
  );
  const ids = rows.map((row) => row.id);
  const totals =
    !from && ids.length
      ? new Map(
          (
            await db
              .select({
                userId: userTracks.userId,
                all: sql<number>`COALESCE(SUM(${userTracks.plays}), 0)`.mapWith(Number),
              })
              .from(userTracks)
              .where(inArray(userTracks.userId, ids))
              .groupBy(userTracks.userId)
          ).map((row) => [row.userId, Number(row.all)])
        )
      : null;
  return rows.map((row) => {
    const value = Number(row.value);
    const all = totals?.get(row.id) ?? Number(row.all);
    return { ...publicUser(row), value, artist: row.artist, share: value / (all || 1) };
  });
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

const building = new Map<LeaderPeriod, Promise<Standings>>();
const STANDINGS_TTL = 600_000;
const BUILD_LEASE = 5_000;
const BUILD_WAIT = 8_000;

async function buildStandings(period: LeaderPeriod, key: string): Promise<Standings> {
  const from = since(period);
  const queries = [listenerStandings(from), devotedBoard(from), loveBoard(from)] as const;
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
    await setJson(key, out, STANDINGS_TTL);
    return out;
  } catch (error) {
    // Keep the lease until sibling scans finish, even if one scan fails first.
    await Promise.allSettled(queries);
    throw error;
  }
}

async function loadStandings(period: LeaderPeriod): Promise<Standings> {
  const key = `leaderboards:v2:${period}`;
  const until = performance.now() + BUILD_WAIT;
  do {
    const cached = await getJson<Standings>(key);
    if (cached) return cached;
    const result = await exclusive(key, BUILD_LEASE, async () => {
      return (await getJson<Standings>(key)) ?? buildStandings(period, key);
    });
    if (result) return result;
    await Bun.sleep(250);
  } while (performance.now() < until);
  return fail(503, "somethingWentWrong");
}

// One scan of a whole window of plays serves every board and page; ten minutes old is fresh enough.
async function standings(period: LeaderPeriod): Promise<Standings> {
  let pending = building.get(period);
  if (!pending) {
    pending = loadStandings(period).finally(() => building.delete(period));
    building.set(period, pending);
  }
  return pending;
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

export const openFollowees = async (userId: number): Promise<PublicUser[]> =>
  withCosmetics(
    await db
      .select(publicCols)
      .from(follows)
      .innerJoin(users, eq(users.id, follows.followeeId))
      .where(and(eq(follows.followerId, userId), openListener()))
  );

export function friendLoves(userId: number, limit: number): Promise<FriendLove[]> {
  const own = alias(lovedTracks, "v");
  const lovedByViewer = db
    .select({ one: sql`1` })
    .from(own)
    .where(and(eq(own.userId, userId), eq(own.trackId, tracks.id)));
  return db
    .select({
      id: tracks.id,
      title: tracks.title,
      duration: tracks.duration,
      artist: artists.name,
      album: albums.title,
      image: trackImage(),
      lovedAt: lovedTracks.createdAt,
      user: users.username,
      userImage: users.imageId,
      loved: flag(exists(lovedByViewer)),
    })
    .from(lovedTracks)
    .innerJoin(follows, and(eq(follows.followeeId, lovedTracks.userId), eq(follows.followerId, userId)))
    .innerJoin(users, eq(users.id, lovedTracks.userId))
    .innerJoin(tracks, eq(tracks.id, lovedTracks.trackId))
    .innerJoin(artists, eq(artists.id, tracks.artistId))
    .leftJoin(albums, eq(albums.id, tracks.albumId))
    .where(and(eq(users.privateListening, false), eq(users.banned, false)))
    .orderBy(desc(lovedTracks.createdAt))
    .limit(limit);
}
