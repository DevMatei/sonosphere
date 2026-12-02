import { and, asc, count, desc, eq, gt, gte, inArray, lt, max, min, sql, type SQL } from "drizzle-orm";
import { db, type Conn } from "../db/client";
import { albums, artists, listenImports, lovedTracks, recordingMbids, scrobbles, tracks, users } from "../db/schema";
import { chartEligible } from "../listening/ranking";
import { like, norm } from "../util";

export type Listen = {
  playedAt: number;
  trackId: number;
  title: string;
  duration: number;
  artist: string;
  artistMbid: string | null;
  album: string | null;
  albumMbid: string | null;
  recordingMbid: string | null;
};

const listenCols = {
  trackId: tracks.id,
  title: tracks.title,
  duration: tracks.duration,
  artist: artists.name,
  artistMbid: artists.mbid,
  album: albums.title,
  albumMbid: albums.mbid,
};

/** Newest first. Only `min` given pages forward from it, as ListenBrainz does. */
export async function listens(userId: number, min_: number, max_: number, limit: number): Promise<Listen[]> {
  if (limit === 0) return [];
  const c = [eq(scrobbles.userId, userId)];
  if (min_) c.push(gt(scrobbles.playedAt, min_));
  if (max_) c.push(lt(scrobbles.playedAt, max_));
  const forward = !!min_ && !max_;

  // Timestamp-only cursors would skip any omitted listens at the page boundary, so ties come along in the same scan.
  const rows = await db.execute<Omit<Listen, "recordingMbid"> & { id: number }>(sql`
    SELECT ${scrobbles.id} AS id, ${scrobbles.playedAt} AS "playedAt", ${tracks.id} AS "trackId",
      ${tracks.title} AS title, ${tracks.duration} AS duration, ${artists.name} AS artist,
      ${artists.mbid} AS "artistMbid", ${albums.title} AS album, ${albums.mbid} AS "albumMbid"
    FROM ${scrobbles}
    JOIN ${tracks} ON ${tracks.id} = ${scrobbles.trackId}
    JOIN ${artists} ON ${artists.id} = ${tracks.artistId}
    LEFT JOIN ${albums} ON ${albums.id} = ${scrobbles.albumId}
    WHERE ${and(...c)}
    ORDER BY ${scrobbles.playedAt} ${forward ? sql`ASC` : sql`DESC`}
    FETCH FIRST (${limit}) ROWS WITH TIES
  `);
  rows.sort((a, b) => (forward ? a.playedAt - b.playedAt || a.id - b.id : b.playedAt - a.playedAt || b.id - a.id));
  const known = await recordingsOf([...new Set(rows.map((row) => row.trackId))]);
  return rows.map(({ id: _, ...listen }) => ({ ...listen, recordingMbid: known.get(listen.trackId) ?? null }));
}

export async function listenSpan(userId: number): Promise<{ oldest: number; latest: number }> {
  const [r] = await db
    .select({ oldest: min(scrobbles.playedAt), latest: max(scrobbles.playedAt) })
    .from(scrobbles)
    .where(eq(scrobbles.userId, userId));
  return { oldest: r?.oldest ?? 0, latest: r?.latest ?? 0 };
}

export async function trackListen(trackId: number): Promise<Omit<Listen, "playedAt"> | null> {
  const [row] = await trackListens([trackId]);
  return row ?? null;
}

export async function trackListens(trackIds: number[]): Promise<Omit<Listen, "playedAt">[]> {
  if (!trackIds.length) return [];
  const rows = await db
    .select(listenCols)
    .from(tracks)
    .innerJoin(artists, eq(artists.id, tracks.artistId))
    .leftJoin(albums, eq(albums.id, tracks.albumId))
    .where(inArray(tracks.id, trackIds));
  const known = await recordingsOf([...new Set(trackIds)]);
  return rows.map((row) => ({ ...row, recordingMbid: known.get(row.trackId) ?? null }));
}

export async function scrobbleAt(userId: number, trackId: number, playedAt: number): Promise<number | null> {
  const [r] = await db
    .select({ id: scrobbles.id })
    .from(scrobbles)
    .where(and(eq(scrobbles.userId, userId), eq(scrobbles.trackId, trackId), eq(scrobbles.playedAt, playedAt)));
  return r?.id ?? null;
}

export async function saveRecordingMbids(pairs: { mbid: string; trackId: number }[], conn: Conn = db): Promise<void> {
  if (pairs.length) await conn.insert(recordingMbids).values(pairs).onConflictDoNothing();
}

export async function trackOfRecording(mbid: string): Promise<number | null> {
  const [r] = await db
    .select({ trackId: recordingMbids.trackId })
    .from(recordingMbids)
    .where(eq(recordingMbids.mbid, mbid));
  return r?.trackId ?? null;
}

export async function recordingsOf(trackIds: number[]): Promise<Map<number, string>> {
  if (!trackIds.length) return new Map();
  const rows = await db
    .select({ trackId: recordingMbids.trackId, mbid: recordingMbids.mbid })
    .from(recordingMbids)
    .where(inArray(recordingMbids.trackId, trackIds));
  return new Map(rows.map((r) => [r.trackId, r.mbid]));
}

export async function tracksOfRecordings(mbids: string[]): Promise<Map<string, number>> {
  if (!mbids.length) return new Map();
  const rows = await db
    .select({ mbid: recordingMbids.mbid, trackId: recordingMbids.trackId })
    .from(recordingMbids)
    .where(inArray(recordingMbids.mbid, [...new Set(mbids)]));
  return new Map(rows.map((r) => [r.mbid, r.trackId]));
}

export async function mbidsOf(table: typeof artists | typeof albums, ids: number[]): Promise<Map<number, string>> {
  if (!ids.length) return new Map();
  const rows = await db.select({ id: table.id, mbid: table.mbid }).from(table).where(inArray(table.id, ids));
  return new Map(rows.filter((r) => r.mbid).map((r) => [r.id, r.mbid!]));
}

export async function artistMbidsOf(table: typeof albums | typeof tracks, ids: number[]): Promise<Map<number, string>> {
  if (!ids.length) return new Map();
  const rows = await db
    .select({ id: table.id, mbid: artists.mbid })
    .from(table)
    .innerJoin(artists, eq(artists.id, table.artistId))
    .where(inArray(table.id, ids));
  return new Map(rows.filter((r) => r.mbid).map((r) => [r.id, r.mbid!]));
}

export type Love = { trackId: number; at: number; userId: number; username: string };

const loveCols = {
  trackId: lovedTracks.trackId,
  at: lovedTracks.createdAt,
  userId: users.id,
  username: users.username,
};

const countLoves = async (w: SQL) => (await db.select({ c: count() }).from(lovedTracks).where(w))[0]?.c ?? 0;

export async function lovesOf(
  userId: number,
  limit: number,
  offset: number
): Promise<{ items: Love[]; total: number }> {
  const w = eq(lovedTracks.userId, userId);
  // A page past the end carries no window count, so that count runs alongside the page rather than after it.
  const [rows, counted] = await Promise.all([
    db
      .select({ ...loveCols, total: sql<number>`count(*) OVER ()::int` })
      .from(lovedTracks)
      .innerJoin(users, eq(users.id, lovedTracks.userId))
      .where(w)
      .orderBy(desc(lovedTracks.createdAt))
      .limit(limit)
      .offset(offset),
    offset ? countLoves(w) : 0,
  ]);
  const total = rows[0]?.total ?? counted;
  return { items: rows.map(({ total: _, ...item }) => item), total };
}

export const lovesAmong = (userId: number, trackIds: number[]): Promise<Love[]> =>
  trackIds.length
    ? db
        .select(loveCols)
        .from(lovedTracks)
        .innerJoin(users, eq(users.id, lovedTracks.userId))
        .where(and(eq(lovedTracks.userId, userId), inArray(lovedTracks.trackId, trackIds)))
    : Promise.resolve([]);

const openLover = and(eq(users.privateListening, false), eq(users.banned, false));

export async function loversOf(
  trackId: number,
  limit: number,
  offset: number
): Promise<{ items: Love[]; total: number }> {
  const w = and(eq(lovedTracks.trackId, trackId), openLover);
  const [rows, counted] = await Promise.all([
    db
      .select({ ...loveCols, total: sql<number>`count(*) OVER ()::int` })
      .from(lovedTracks)
      .innerJoin(users, eq(users.id, lovedTracks.userId))
      .where(w)
      .orderBy(desc(lovedTracks.createdAt))
      .limit(limit)
      .offset(offset),
    offset
      ? db
          .select({ c: count() })
          .from(lovedTracks)
          .innerJoin(users, eq(users.id, lovedTracks.userId))
          .where(w)
          .then((r) => r[0]?.c ?? 0)
      : 0,
  ]);
  const total = rows[0]?.total ?? counted;
  return { items: rows.map(({ total: _, ...item }) => item), total };
}

export async function latestImport(userId: number, service: string): Promise<number> {
  const [r] = await db
    .select({ ts: listenImports.ts })
    .from(listenImports)
    .where(and(eq(listenImports.userId, userId), eq(listenImports.service, service)));
  return r?.ts ?? 0;
}

export async function setLatestImport(userId: number, service: string, ts: number): Promise<void> {
  await db
    .insert(listenImports)
    .values({ userId, service, ts })
    .onConflictDoUpdate({ target: [listenImports.userId, listenImports.service], set: { ts } });
}

/** Moves an import cursor forward; a reply from an older run can never move it back. */
export async function advanceLatestImport(userId: number, service: string, ts: number, conn: Conn = db): Promise<void> {
  await conn
    .insert(listenImports)
    .values({ userId, service, ts })
    .onConflictDoUpdate({
      target: [listenImports.userId, listenImports.service],
      set: { ts: sql`greatest(${listenImports.ts}, ${ts})` },
    });
}

export const searchUsers = (term: string): Promise<{ username: string }[]> =>
  db
    .select({ username: users.username })
    .from(users)
    .where(and(sql`${users.usernameNorm} LIKE ${like(norm(term))}`, eq(users.banned, false)))
    .orderBy(sql`length(${users.usernameNorm})`, asc(users.usernameNorm))
    .limit(10);

export async function byMbid(table: typeof artists | typeof albums, mbid: string) {
  const name = table === artists ? artists.name : albums.title;
  const [r] = await db.select({ id: table.id, name }).from(table).where(eq(table.mbid, mbid)).limit(1);
  return r ?? null;
}

/** The people who played the artist or album most, leaving out anyone who keeps their listening private. */
export async function topListeners(where: SQL, from: number, to: number, limit: number) {
  const w = and(
    where,
    gte(scrobbles.playedAt, from),
    lt(scrobbles.playedAt, to),
    eq(users.privateListening, false),
    chartEligible()
  );
  const plays = count().as("plays");
  const [items, [t]] = await Promise.all([
    db
      .select({ username: users.username, plays })
      .from(scrobbles)
      .innerJoin(users, eq(users.id, scrobbles.userId))
      .where(w)
      .groupBy(users.id)
      .orderBy(desc(plays))
      .limit(limit),
    db
      .select({ plays: count(), people: sql<number>`count(DISTINCT ${scrobbles.userId})::int` })
      .from(scrobbles)
      .innerJoin(users, eq(users.id, scrobbles.userId))
      .where(w),
  ]);
  return { items, plays: t?.plays ?? 0, people: t?.people ?? 0 };
}

export type Bucket = "day" | "month" | "year";

export const activity = (userId: number, bucket: Bucket, from: number | undefined, to: number) =>
  db.execute<{ start: number; plays: number }>(sql`
    SELECT extract(epoch FROM date_trunc(${bucket}, to_timestamp(${scrobbles.playedAt}) AT TIME ZONE 'UTC'))::int AS start,
      count(*)::int AS plays
    FROM ${scrobbles}
    WHERE ${scrobbles.userId} = ${userId} AND ${scrobbles.playedAt} < ${to}
      ${from === undefined ? sql.empty() : sql`AND ${scrobbles.playedAt} >= ${from}`}
    GROUP BY 1`);

export const hourly = (userId: number, from: number, to: number) =>
  db.execute<{ dow: number; hour: number; plays: number }>(sql`
    SELECT extract(isodow FROM to_timestamp(${scrobbles.playedAt}) AT TIME ZONE 'UTC')::int AS dow,
      extract(hour FROM to_timestamp(${scrobbles.playedAt}) AT TIME ZONE 'UTC')::int AS hour,
      count(*)::int AS plays
    FROM ${scrobbles}
    WHERE ${scrobbles.userId} = ${userId} AND ${scrobbles.playedAt} >= ${from} AND ${scrobbles.playedAt} < ${to}
    GROUP BY 1, 2`);
