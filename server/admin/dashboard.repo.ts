import { and, count, countDistinct, desc, eq, gte, isNull, or, sql, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { db } from "../db/client";
import {
  albums,
  artists,
  dmFlags,
  journals,
  reports,
  scrobbles,
  shouts,
  tracks,
  users,
  wikiLocks,
  wikis,
} from "../db/schema";
import { timeBucket } from "../db/dialect";
import { exclusive, getJson, setJson } from "../kv";
import { fail } from "../http";
import { publicCols } from "../users/repo";
import { withCosmetics } from "../users/appearance";
import { administratorSql, staffSql } from "../access/sql";
import type { Dashboard, DayCount } from "../../shared/admin";

const DAY = 86400;
const TOTALS_TTL = 60;
const ACTIVITY_TTL_MS = 60 * 60_000;

type Totals = Dashboard["totals"];
type Activity = Dashboard["series"];

// Staff reopen the dashboard repeatedly, and whole-table counts only need to be roughly current.
let cached: { at: number; pending: Promise<Totals> } | null = null;

const totalsKey = (t: number) => `admin:totals:v2:${Math.floor(t / TOTALS_TTL)}`;

async function sharedDashboard<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  for (let waited = 0; waited < 5000; waited += 100) {
    const cached = await getJson<T>(key);
    if (cached !== null) return cached;
    const fresh = await exclusive(`${key}:load`, 60_000, async () => {
      const cached = await getJson<T>(key);
      if (cached !== null) return cached;
      const value = await load();
      await setJson(key, value, ttl);
      return value;
    });
    if (fresh !== null) return fresh;
    await Bun.sleep(100);
  }
  return fail(503, "tooManyRequestsTryAgain");
}

export async function totals(t: number): Promise<Totals> {
  if (cached && t - cached.at < TOTALS_TTL) return cached.pending;
  const entry = { at: t, pending: sharedDashboard(totalsKey(t), TOTALS_TTL * 1000, () => loadTotals(t)) };
  cached = entry;
  void entry.pending.catch(() => {
    if (cached === entry) cached = null;
  });
  return entry.pending;
}

async function loadTotals(t: number): Promise<Totals> {
  const week = t - 7 * DAY;
  const staffOnly = and(staffSql(sql`${users.id}`), eq(users.banned, false));
  const counted = (condition: SQL) => sql<number>`count(*) filter (where ${condition})`.mapWith(Number);
  const imported = eq(scrobbles.source, "import");
  const openReport = eq(reports.status, "open");
  const recentReport = gte(reports.createdAt, week);
  const [
    [listens],
    [accounts],
    [scrobbleTotals],
    [reportCounts],
    openFlags,
    shouts7,
    journals7,
    wikis7,
    artistsTotal,
    albumsTotal,
    tracksTotal,
    lockedWikis,
  ] = await Promise.all([
    db
      .select({ active: countDistinct(scrobbles.userId), plays: count(), imported: counted(imported) })
      .from(scrobbles)
      .where(gte(scrobbles.playedAt, week)),
    db
      .select({
        total: count(),
        new7: counted(gte(users.registeredAt, week)),
        new30: counted(gte(users.registeredAt, t - 30 * DAY)),
        suspended: counted(and(eq(users.suspended, true), eq(users.banned, false))!),
        banned: counted(eq(users.banned, true)),
        admins: counted(and(staffOnly, administratorSql(sql`${users.id}`))!),
        moderators: counted(and(staffOnly, sql`NOT ${administratorSql(sql`${users.id}`)}`)!),
      })
      .from(users),
    db.select({ total: count(), imported: counted(imported) }).from(scrobbles),
    db
      .select({ open: counted(openReport), recent: counted(recentReport) })
      .from(reports)
      .where(or(openReport, recentReport)),
    db.$count(dmFlags, isNull(dmFlags.resolvedAt)),
    db.$count(shouts, gte(shouts.createdAt, week)),
    db.$count(journals, gte(journals.createdAt, week)),
    db.$count(wikis, gte(wikis.createdAt, week)),
    db.$count(artists),
    db.$count(albums),
    db.$count(tracks),
    db.$count(wikiLocks),
  ]);
  return {
    users: accounts!.total,
    newUsers7: accounts!.new7,
    newUsers30: accounts!.new30,
    active7: listens!.active,
    scrobbles: scrobbleTotals!.total,
    importedScrobbles: scrobbleTotals!.imported,
    importedScrobbles7: listens!.imported,
    scrobbles7: listens!.plays,
    openReports: reportCounts!.open,
    openFlags,
    reports7: reportCounts!.recent,
    suspended: accounts!.suspended,
    banned: accounts!.banned,
    admins: accounts!.admins,
    moderators: accounts!.moderators,
    shouts7,
    journals7,
    wikis7,
    artists: artistsTotal,
    albums: albumsTotal,
    tracks: tracksTotal,
    lockedWikis,
  };
}

// Keyed by UTC day, "YYYY-MM-DD".
async function perDay(table: PgTable, time: PgColumn, from: number): Promise<Map<string, number>> {
  const day = timeBucket(time, "day");
  const rows = await db.select({ d: day, c: count() }).from(table).where(gte(time, from)).groupBy(sql`1`);
  return new Map(rows.map((r) => [String(r.d), r.c]));
}

function series(from: number, days: number, ...counts: Map<string, number>[]): DayCount[] {
  return Array.from({ length: days }, (_, i) => {
    const ts = from + i * DAY;
    const d = new Date(ts * 1000).toISOString().slice(0, 10);
    return { day: ts, count: counts.reduce((n, m) => n + (m.get(d) ?? 0), 0) };
  });
}

let cachedActivity: { from: number; days: number; at: number; pending: Promise<Activity> } | null = null;

const activityKey = (from: number, days: number) => `admin:activity:${from}:${days}`;

export async function activity(from: number, days: number): Promise<Activity> {
  const at = Date.now();
  if (cachedActivity?.from === from && cachedActivity.days === days && at - cachedActivity.at < ACTIVITY_TTL_MS) {
    return cachedActivity.pending;
  }

  const key = activityKey(from, days);
  const entry = { from, days, at, pending: sharedDashboard(key, ACTIVITY_TTL_MS, () => loadActivity(from, days)) };
  cachedActivity = entry;
  void entry.pending.catch(() => {
    if (cachedActivity === entry) cachedActivity = null;
  });
  return entry.pending;
}

async function loadActivity(from: number, days: number): Promise<Activity> {
  const [plays, signups, filedReports, shoutPosts, journalPosts, wikiPosts] = await Promise.all([
    perDay(scrobbles, scrobbles.playedAt, from),
    perDay(users, users.registeredAt, from),
    perDay(reports, reports.createdAt, from),
    perDay(shouts, shouts.createdAt, from),
    perDay(journals, journals.createdAt, from),
    perDay(wikis, wikis.createdAt, from),
  ]);
  return {
    scrobbles: series(from, days, plays),
    signups: series(from, days, signups),
    reports: series(from, days, filedReports),
    posts: series(from, days, shoutPosts, journalPosts, wikiPosts),
  };
}

export const newestUsers = async (limit: number): Promise<Dashboard["recentUsers"]> =>
  withCosmetics(
    await db
      .select({ ...publicCols, registeredAt: users.registeredAt })
      .from(users)
      .orderBy(desc(users.registeredAt), desc(users.id))
      .limit(limit)
  );
