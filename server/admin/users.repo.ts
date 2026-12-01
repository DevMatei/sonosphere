import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  max,
  notLike,
  or,
  sql,
  sum,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, transact } from "../db/client";
import { notifyWatched } from "../discord/repo";
import { markBan, unmarkBan } from "../auth/ips";
import {
  apiSessions,
  apiTokens,
  auditLog,
  blocks,
  dmFlags,
  emailTokens,
  dmMessages,
  dmThreads,
  follows,
  importJobs,
  journals,
  lovedTracks,
  modNotes,
  nowPlaying,
  oauthAccounts,
  playlists,
  reports,
  scrobbles,
  sessions,
  shouts,
  spotifyLinks,
  taggings,
  userTracks,
  userTrust,
  users,
  wikis,
} from "../db/schema";
import { jsonField, matches } from "../db/dialect";
import { first, now } from "../util";
import type { User } from "../users/repo";
import type { AuditEntry } from "../site/audit";
import { snapshotOf } from "../moderation/repo";
import { auditRows } from "../site/repo";
import { auditTx } from "../site/audit";
import { handOffGroupsTx } from "../dm/groups.repo";
import { probationSql } from "../trust/repo";
import { administratorSql, staffSql } from "../access/sql";
import type { AuditRow, ModNote, ReportBrief, StaffUserLink, StaffUserPage } from "../../shared/admin";

const DAY = 86400;
type Actor = { id: number; username: string };

// A report is "against" an account when it reports the profile itself or something the account wrote.
const against = (userId: SQL | typeof users.id, username: SQL | typeof users.username) =>
  or(
    and(eq(reports.targetType, "user"), eq(reports.targetId, userId)),
    eq(jsonField(reports.snapshot, "author"), username)
  );
const playsOf = (id: SQL) =>
  sql<number>`(SELECT COALESCE(SUM(${userTracks.plays}), 0) FROM ${userTracks} WHERE ${userTracks.userId} = ${id})`.mapWith(
    Number
  );
const loginOf = (id: SQL) =>
  sql<number | null>`(SELECT MAX(${sessions.createdAt}) FROM ${sessions} WHERE ${sessions.userId} = ${id})`.mapWith(
    Number
  );

const SUMMARY_TTL = 15_000;
const MAX_SUMMARIES = 1_000;
const listSummaries = new Map<number, { scrobbles: number; lastLogin: number | null; expiresAt: number }>();
const userSummaries = new Map<number, { at: number; value: Pick<StaffUserPage, "counts" | "lastLogin"> }>();

type UserFilter =
  | "all"
  | "staff"
  | "admins"
  | "moderators"
  | "suspended"
  | "banned"
  | "reported"
  | "unconfirmed"
  | "probation";
type UserSort = "username" | "registered" | "scrobbles" | "reports" | "login";
const notBanned = eq(users.banned, false);
const FILTERS: Record<Exclude<UserFilter, "reported">, SQL | undefined> = {
  all: undefined,
  staff: and(staffSql(sql`${users.id}`), notBanned),
  admins: and(staffSql(sql`${users.id}`), administratorSql(sql`${users.id}`), notBanned),
  moderators: and(staffSql(sql`${users.id}`), sql`NOT ${administratorSql(sql`${users.id}`)}`, notBanned),
  suspended: and(eq(users.suspended, true), notBanned),
  banned: eq(users.banned, true),
  unconfirmed: and(isNull(users.emailVerifiedAt), notLike(users.email, "%.invalid")),
  probation: and(probationSql, notBanned),
};
type UserQuery = {
  filter: UserFilter;
  sort: UserSort;
  ascending: boolean;
  pattern: string | null;
  searchEmail: boolean;
  limit: number;
  offset: number;
};
export async function listUsers(q: UserQuery) {
  const p = q.pattern;
  const search =
    p === null
      ? undefined
      : or(
          matches(users.usernameNorm, p),
          matches(users.realname, p),
          q.searchEmail ? matches(users.email, p) : undefined
        );
  const { filter } = q;
  const reported = filter === "reported";
  const where = and(reported ? undefined : FILTERS[filter], search);
  const order = q.ascending ? asc : desc;
  const plays = db
    .select({ userId: userTracks.userId, total: sum(userTracks.plays).as("play_count") })
    .from(userTracks)
    .groupBy(userTracks.userId)
    .as("user_plays");
  const logins = db
    .select({ userId: sessions.userId, last: max(sessions.createdAt).as("last") })
    .from(sessions)
    .groupBy(sessions.userId)
    .as("user_logins");
  // A report is against a profile when it targets the account or names it in its snapshot, once per report.
  const reportPairs = db
    .select({ userId: reports.targetId, reportId: reports.id })
    .from(reports)
    .where(and(eq(reports.status, "open"), eq(reports.targetType, "user")))
    .union(
      db
        .select({ userId: users.id, reportId: reports.id })
        .from(reports)
        .innerJoin(users, eq(users.username, jsonField(reports.snapshot, "author")))
        .where(eq(reports.status, "open"))
    )
    .as("report_pairs");
  const reportCounts = db
    .select({ userId: reportPairs.userId, total: count().as("report_count") })
    .from(reportPairs)
    .groupBy(reportPairs.userId)
    .as("user_reports");
  const joinedReports = reported || q.sort === "reports";
  const openReports = sql<number>`coalesce(${reportCounts.total}, 0)`.mapWith(Number);
  const sortKeys = {
    username: sql`${users.usernameNorm}`,
    registered: sql`${users.registeredAt}`,
    scrobbles: sql`coalesce(${plays.total}, 0)`,
    reports: openReports,
    login: sql`${logins.last}`,
  };
  const sortValue = sql`${sortKeys[q.sort]}`.as("sort_value");
  let pageQuery = db
    .select({
      id: users.id,
      username: users.username,
      realname: users.realname,
      imageId: users.imageId,
      email: q.searchEmail ? users.email : sql<null>`NULL`.as("email"),
      unconfirmed: sql<boolean>`COALESCE(${users.emailVerifiedAt}, 0) = 0 AND ${users.email} NOT LIKE '%.invalid'`.as(
        "unconfirmed"
      ),
      registeredAt: users.registeredAt,
      isAdmin: staffSql(sql`${users.id}`).as("isAdmin"),
      role: sql<string>`CASE WHEN ${administratorSql(sql`${users.id}`)} THEN 'admin'
        WHEN ${staffSql(sql`${users.id}`)} THEN 'moderator' ELSE 'user' END`.as("role"),
      suspended: users.suspended,
      banned: users.banned,
      showCosmetics: users.showCosmetics,
      usernameFont: users.usernameFont,
      profileAccent: users.profileAccent,
      profileAccentEnd: users.profileAccentEnd,
      sortValue,
      total: sql<number>`count(*) over ()`.mapWith(Number).as("total"),
      openReports: (joinedReports ? openReports : sql<null>`NULL`).as("open_reports"),
    })
    .from(users)
    .$dynamic();
  if (q.sort === "scrobbles") pageQuery = pageQuery.leftJoin(plays, eq(plays.userId, users.id));
  else if (q.sort === "login") pageQuery = pageQuery.leftJoin(logins, eq(logins.userId, users.id));
  if (reported) pageQuery = pageQuery.innerJoin(reportCounts, eq(reportCounts.userId, users.id));
  else if (joinedReports) pageQuery = pageQuery.leftJoin(reportCounts, eq(reportCounts.userId, users.id));
  const page = pageQuery
    .where(where)
    .orderBy(order(sortValue), desc(users.id))
    .limit(q.limit)
    .offset(q.offset)
    .as("page");
  const { sortValue: pageSort, total: pageTotal, openReports: pageOpenReports, ...columns } = page._.selectedFields;
  const sortedNumber = sql<number>`${pageSort}`.mapWith(Number);
  const rows = await db
    .select({ ...columns, sortValue: sortedNumber, total: pageTotal, openReports: pageOpenReports })
    .from(page)
    .orderBy(order(pageSort), desc(page.id));
  const ids = rows.map((r) => r.id);
  const [pagePlays, pageLogins, pageReportCounts, spotify, discord, lastfm, trusted] = ids.length
    ? await Promise.all([
        q.sort === "scrobbles"
          ? []
          : db
              .select({ userId: userTracks.userId, n: sum(userTracks.plays).mapWith(Number) })
              .from(userTracks)
              .where(inArray(userTracks.userId, ids))
              .groupBy(userTracks.userId),
        q.sort === "login"
          ? []
          : db
              .select({ userId: sessions.userId, last: max(sessions.createdAt) })
              .from(sessions)
              .where(inArray(sessions.userId, ids))
              .groupBy(sessions.userId),
        joinedReports
          ? []
          : db
              .select({ userId: reportPairs.userId, n: count() })
              .from(reportPairs)
              .where(inArray(reportPairs.userId, ids))
              .groupBy(reportPairs.userId),
        db.select({ userId: spotifyLinks.userId }).from(spotifyLinks).where(inArray(spotifyLinks.userId, ids)),
        db
          .select({ userId: oauthAccounts.userId })
          .from(oauthAccounts)
          .where(and(inArray(oauthAccounts.userId, ids), eq(oauthAccounts.provider, "discord"))),
        db
          .select({ userId: importJobs.userId })
          .from(importJobs)
          .where(and(inArray(importJobs.userId, ids), eq(importJobs.kind, "lastfm"), eq(importJobs.status, "done"))),
        db
          .select({ userId: userTrust.userId })
          .from(userTrust)
          .where(and(inArray(userTrust.userId, ids), or(eq(userTrust.held, true), isNotNull(userTrust.clearedAt)))),
      ])
    : [[], [], [], [], [], [], []];
  const playsOfId = new Map(pagePlays.map((r) => [r.userId, r.n]));
  const loginOfId = new Map(pageLogins.map((r) => [r.userId, r.last]));
  const reportsOfId = new Map(pageReportCounts.map((r) => [r.userId, Number(r.n)]));
  const linksOfId = new Map<number, StaffUserLink[]>();
  const addLink = (rows: { userId: number }[], link: StaffUserLink) => {
    for (const { userId } of rows) linksOfId.set(userId, [...(linksOfId.get(userId) ?? []), link]);
  };
  addLink(spotify, "spotify");
  addLink(discord, "discord");
  addLink(lastfm, "lastfm");
  const trustedOfId = new Set(trusted.map((r) => r.userId));
  const items = rows.map(({ sortValue, total: _total, openReports, ...row }) => ({
    ...row,
    scrobbles: q.sort === "scrobbles" ? sortValue : (playsOfId.get(row.id) ?? 0),
    openReports: openReports ?? reportsOfId.get(row.id) ?? 0,
    lastLogin: q.sort === "login" ? sortValue : (loginOfId.get(row.id) ?? null),
    probation: !row.isAdmin && !trustedOfId.has(row.id),
    links: linksOfId.get(row.id) ?? [],
  }));
  const expiresAt = Date.now() + SUMMARY_TTL;
  for (const { id, scrobbles, lastLogin } of items) {
    const previous = listSummaries.get(id);
    if (previous && previous.expiresAt > expiresAt) continue;
    listSummaries.delete(id);
    listSummaries.set(id, { scrobbles, lastLogin, expiresAt });
  }
  while (listSummaries.size > MAX_SUMMARIES) {
    const oldest = listSummaries.keys().next();
    if (oldest.done) break;
    listSummaries.delete(oldest.value);
  }
  return { rows: items, total: rows[0]?.total ?? 0 };
}

const contentCountColumns = (id: number, scrobbles: SQL<number>) => ({
  scrobbles,
  shouts: db.$count(shouts, eq(shouts.authorId, id)),
  journals: db.$count(journals, eq(journals.userId, id)),
});

export async function contentCounts(id: number): Promise<{ scrobbles: number; shouts: number; journals: number }> {
  const [counts] = await db.select(contentCountColumns(id, playsOf(sql`${id}`))).from(sql`(SELECT 1) AS summary`);
  return counts!;
}

export async function userSummary(id: number): Promise<Pick<StaffUserPage, "counts" | "lastLogin">> {
  const memo = userSummaries.get(id);
  if (memo && Date.now() - memo.at < SUMMARY_TTL) return memo.value;
  const cached = listSummaries.get(id);
  const recent = cached && cached.expiresAt > Date.now() ? cached : undefined;
  const plays = recent ? sql<number>`${recent.scrobbles}::bigint`.mapWith(Number) : playsOf(sql`${id}`);
  const login = recent ? sql<number | null>`${recent.lastLogin}::bigint`.mapWith(Number) : loginOf(sql`${id}`);
  const [summary] = await db
    .select({
      ...contentCountColumns(id, plays),
      loved: db.$count(lovedTracks, eq(lovedTracks.userId, id)),
      wikiEdits: db.$count(wikis, eq(wikis.authorId, id)),
      playlists: db.$count(playlists, eq(playlists.userId, id)),
      tags: db.$count(taggings, eq(taggings.userId, id)),
      followers: db.$count(follows, eq(follows.followeeId, id)),
      following: db.$count(follows, eq(follows.followerId, id)),
      blockedBy: db.$count(blocks, eq(blocks.blockedId, id)),
      sessions: db.$count(sessions, eq(sessions.userId, id)),
      apiSessions: db.$count(apiSessions, eq(apiSessions.userId, id)),
      lastLogin: login,
    })
    .from(sql`(SELECT 1) AS summary`);
  const { lastLogin, ...counts } = summary!;
  const value = { counts, lastLogin };
  userSummaries.set(id, { at: Date.now(), value });
  while (userSummaries.size > MAX_SUMMARIES) {
    const oldest = userSummaries.keys().next();
    if (oldest.done) break;
    userSummaries.delete(oldest.value);
  }
  return value;
}

export async function lastScrobbleOf(id: number): Promise<number | null> {
  const row = await first(
    db
      .select({ t: max(scrobbles.playedAt) })
      .from(scrobbles)
      .where(eq(scrobbles.userId, id))
  );
  return row?.t ?? null;
}

async function reportList(where: SQL | undefined): Promise<ReportBrief[]> {
  const reporter = alias(users, "reporter");
  const resolver = alias(users, "resolver");
  const profile = alias(users, "profile");
  const rows = await db
    .select({
      id: reports.id,
      type: reports.targetType,
      reason: reports.reason,
      status: reports.status,
      outcome: reports.outcome,
      createdAt: reports.createdAt,
      reporter: reporter.username,
      resolver: resolver.username,
      snapshot: reports.snapshot,
      profile: profile.username,
    })
    .from(reports)
    .leftJoin(reporter, eq(reporter.id, reports.reporterId))
    .leftJoin(resolver, eq(resolver.id, reports.resolvedBy))
    .leftJoin(profile, and(eq(reports.targetType, "user"), eq(profile.id, reports.targetId)))
    .where(where)
    .orderBy(desc(reports.createdAt))
    .limit(30);
  return rows.map(({ snapshot, profile, ...r }) => {
    const snap = snapshotOf(snapshot);
    return { ...r, where: snap.where ?? "", author: profile ?? snap.author ?? null };
  });
}

export const reportsAgainst = (u: User): Promise<ReportBrief[]> =>
  reportList(against(sql`${u.id}`, sql`${u.username}`));
export const reportsBy = (id: number): Promise<ReportBrief[]> => reportList(eq(reports.reporterId, id));

export const recentShouts = (id: number, limit: number) =>
  db
    .select({
      id: shouts.id,
      body: shouts.body,
      targetType: shouts.targetType,
      targetId: shouts.targetId,
      createdAt: shouts.createdAt,
    })
    .from(shouts)
    .where(eq(shouts.authorId, id))
    .orderBy(desc(shouts.createdAt))
    .limit(limit);

const threadsOf = (id: number) => or(eq(dmThreads.userLo, id), eq(dmThreads.userHi, id));

// Staff actions on the account, on its profile, or reading its conversations.
export function userHistory(id: number, limit: number): Promise<AuditRow[]> {
  const isTheirThread = exists(
    db
      .select({ id: dmThreads.id })
      .from(dmThreads)
      .where(and(eq(dmThreads.id, auditLog.targetId), threadsOf(id)))
  );
  const where = or(
    eq(auditLog.subjectId, id),
    and(eq(auditLog.targetType, "user"), eq(auditLog.targetId, id)),
    and(eq(auditLog.targetType, "dm_thread"), isTheirThread)
  );
  return auditRows(where, limit, 0);
}

export async function dmActivity(u: User, t: number): Promise<StaffUserPage["dm"]> {
  const week = t - 7 * DAY;
  const [threads, started, sent, openFlags, reported] = await Promise.all([
    db.$count(dmThreads, threadsOf(u.id)),
    db
      .select({
        day: sql<number>`count(*) filter (where ${dmThreads.createdAt} >= ${t - DAY})`.mapWith(Number),
        week: count(),
      })
      .from(dmThreads)
      .where(and(eq(dmThreads.requesterId, u.id), gte(dmThreads.createdAt, week))),
    db
      .select({
        all: count(),
        week: sql<number>`count(*) filter (where ${dmMessages.createdAt} >= ${week})`.mapWith(Number),
      })
      .from(dmMessages)
      .where(eq(dmMessages.senderId, u.id)),
    db.$count(dmFlags, and(eq(dmFlags.userId, u.id), isNull(dmFlags.resolvedAt))),
    first(
      db
        .select({ c: count() })
        .from(reports)
        .innerJoin(dmMessages, eq(dmMessages.id, reports.targetId))
        .where(and(eq(reports.targetType, "dm"), eq(reports.status, "open"), eq(dmMessages.senderId, u.id)))
    ),
  ]);
  return {
    muted: u.dmMuted,
    policy: u.dmPolicy || "requests",
    threads,
    startedDay: started[0]!.day,
    startedWeek: started[0]!.week,
    sent: sent[0]!.all,
    sentWeek: sent[0]!.week,
    openFlags,
    openReports: reported?.c ?? 0,
  };
}

export const notesOn = (userId: number): Promise<ModNote[]> =>
  db
    .select({ id: modNotes.id, body: modNotes.body, createdAt: modNotes.createdAt, author: users.username })
    .from(modNotes)
    .leftJoin(users, eq(users.id, modNotes.authorId))
    .where(eq(modNotes.userId, userId))
    .orderBy(desc(modNotes.createdAt), desc(modNotes.id))
    .limit(100);

export async function addNote(userId: number, authorId: number, body: string): Promise<number> {
  const [row] = await db
    .insert(modNotes)
    .values({ userId, authorId, body, createdAt: now() })
    .returning({ id: modNotes.id });
  return row!.id;
}

export const findNote = (id: number) =>
  first(
    db
      .select({
        id: modNotes.id,
        userId: modNotes.userId,
        authorId: modNotes.authorId,
        body: modNotes.body,
        username: users.username,
      })
      .from(modNotes)
      .innerJoin(users, eq(users.id, modNotes.userId))
      .where(eq(modNotes.id, id))
      .limit(1)
  );

export async function deleteNote(id: number): Promise<void> {
  await db.delete(modNotes).where(eq(modNotes.id, id));
}

// Also drops any confirmation link still out.
export async function setVerified(id: number, at: number): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.update(users).set({ emailVerifiedAt: at }).where(eq(users.id, id));
    await tx.delete(emailTokens).where(and(eq(emailTokens.userId, id), eq(emailTokens.kind, "verify")));
  });
}

export async function setSuspended(id: number, suspended: boolean): Promise<void> {
  await transact(async (tx) => {
    await tx.update(users).set({ suspended }).where(eq(users.id, id));
    await notifyWatched(tx, id);
  });
}

export async function setDmMuted(id: number, dmMuted: boolean): Promise<void> {
  await db.update(users).set({ dmMuted }).where(eq(users.id, id));
}

export async function setBanned(
  actor: Actor,
  id: number,
  banned: boolean,
  reason: string,
  entry: AuditEntry
): Promise<void> {
  await transact(async (tx) => {
    if (banned) {
      const [u] = await tx
        .update(users)
        .set({ banned: true, bannedAt: now(), banReason: reason })
        .where(eq(users.id, id))
        .returning();
      await markBan(tx, u!);
      await tx.delete(sessions).where(eq(sessions.userId, id));
      await tx.delete(apiSessions).where(eq(apiSessions.userId, id));
      await tx.delete(apiTokens).where(eq(apiTokens.userId, id));
      await tx.delete(nowPlaying).where(eq(nowPlaying.userId, id));
    } else {
      await tx.update(users).set({ banned: false, bannedAt: null, banReason: "" }).where(eq(users.id, id));
      await unmarkBan(tx, id);
    }
    await notifyWatched(tx, id);
    await auditTx(tx, actor, entry);
  });
}

// Returns how many sessions (site and API) were ended.
export async function revokeSessions(id: number): Promise<number> {
  return transact(async (tx) => {
    const site = await tx.delete(sessions).where(eq(sessions.userId, id)).returning({ token: sessions.token });
    const api = await tx.delete(apiSessions).where(eq(apiSessions.userId, id)).returning({ key: apiSessions.key });
    await tx.delete(apiTokens).where(eq(apiTokens.userId, id));
    return site.length + api.length;
  });
}

export async function deleteAccount(actor: Actor, t: User, entry: AuditEntry): Promise<void> {
  await transact(async (tx) => {
    await tx
      .update(reports)
      .set({ status: "closed", outcome: "account deleted", resolvedBy: actor.id, resolvedAt: now() })
      .where(and(eq(reports.status, "open"), against(sql`${t.id}`, sql`${t.username}`)));
    // other people's comments on their journal posts and shouts on their profile don't cascade
    const theirJournals = tx.select({ id: journals.id }).from(journals).where(eq(journals.userId, t.id));
    await tx.delete(shouts).where(and(eq(shouts.targetType, "journal"), inArray(shouts.targetId, theirJournals)));
    await tx.delete(shouts).where(and(eq(shouts.targetType, "user"), eq(shouts.targetId, t.id)));
    await tx.delete(modNotes).where(eq(modNotes.userId, t.id));
    await handOffGroupsTx(tx, t.id);
    // everything else cascades; the profile picture goes with the next images sweep
    await tx.delete(users).where(eq(users.id, t.id));
    await notifyWatched(tx, t.id);
    await auditTx(tx, actor, entry);
  });
}
