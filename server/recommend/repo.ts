import { lovedBy } from "../listening/loved";
import { and, asc, count, desc, eq, gte, inArray, or, sql, type SQL } from "drizzle-orm";
import { trackImage } from "../catalog/art";
import { db, transact } from "../db/client";
export { databaseUrl } from "../db/client";
import {
  albums,
  artists,
  meta,
  recDislikes,
  scrobbles,
  similarArtists,
  taggings,
  tasteFactors,
  tasteNorms,
  tasteQueue,
  trackArtists,
  tracks,
  userArtists,
  userNeighbours,
  userTracks,
  users,
} from "../db/schema";
import type { TopTrack } from "../../shared/listening";
import type { DislikeKind, DismissedRecommendation } from "../../shared/recommend";
import { now, rid } from "../util";
import { getJson, setJson } from "../kv";
import { publicCols } from "../users/repo";
import { SCROBBLE_CHANGE_LOCK } from "../listening/change-lock";

type Kind = "artist" | "user";
// log-scaled so one obsessive listener does not outweigh many casual ones
const weight = (plays: unknown) => sql`ln(1 + ${plays})`;
const WATERMARK = "taste_watermark";
const QUEUE_CHANGE_IDS = 2_000;
// a fan's plays past this depth add little to an overlap
const FAN_DEPTH = 500;
// shared artists sit high in both libraries
const SHARED_DEPTH = 500;
// a claimed queue item is hidden from other workers until this lease runs out
const QUEUE_LEASE = 5 * 60;
const rowsOf = async <T>(query: SQL): Promise<T[]> => [...(await db.execute(query))] as T[];
const maxScrobbleId = sql<number>`COALESCE(MAX(${scrobbles.id}), 0)`;
const idList = (ids: number[]) =>
  sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `
  );

/** Queues one bounded scrobble range and reports whether more ranges may be waiting. */
export async function queueChanged(budgetMs: number): Promise<boolean> {
  const [fence] = await transact((tx) =>
    tx.execute<{ mark: string | null; last: number }>(sql`
    WITH fence AS MATERIALIZED (SELECT pg_try_advisory_xact_lock(${SCROBBLE_CHANGE_LOCK}) AS held)
    SELECT (SELECT value FROM ${meta} WHERE key = ${WATERMARK}) AS mark,
           (SELECT ${maxScrobbleId} FROM ${scrobbles}) AS last
    FROM fence WHERE held
  `)
  );
  if (!fence) return true;
  const from = Number(fence.mark) || 0;
  const to = Math.min(fence.last, from + QUEUE_CHANGE_IDS);
  if (to <= from) return false;

  await transact(async (tx) => {
    await tx.execute(sql`SELECT set_config('statement_timeout', ${`${Math.max(1, Math.floor(budgetMs))}ms`}, true)`);
    const at = now();
    await tx.execute(sql`
      WITH plays AS MATERIALIZED (
        SELECT user_id, artist_id, track_id FROM ${scrobbles} WHERE id > ${from} AND id <= ${to}
      ), changed AS (
        SELECT 'artist' AS kind, artist_id AS id FROM plays
        UNION SELECT 'artist', c.artist_id FROM plays p JOIN ${trackArtists} c ON c.track_id = p.track_id
        UNION SELECT 'user', user_id FROM plays
      )
      INSERT INTO ${tasteQueue} (kind, id, queued_at)
      SELECT kind, id, ${at}::integer FROM changed ON CONFLICT DO NOTHING
    `);
    if (fence.mark === null) {
      await tx
        .insert(meta)
        .values({ key: WATERMARK, value: String(to) })
        .onConflictDoNothing();
    } else {
      await tx
        .update(meta)
        .set({ value: String(to) })
        .where(and(eq(meta.key, WATERMARK), eq(meta.value, fence.mark)));
    }
  });
  return to < fence.last;
}

export async function queue(kind: Kind, id: number) {
  await db.insert(tasteQueue).values({ kind, id, queuedAt: now() }).onConflictDoNothing();
}

export async function queueAll(kind: Kind, ids: number[]) {
  const unique = [...new Set(ids)];
  if (!unique.length) return;
  await db
    .insert(tasteQueue)
    .values(unique.map((id) => ({ kind, id, queuedAt: now() })))
    .onConflictDoNothing();
}

export async function due(limit: number): Promise<{ kind: Kind; id: number }[]> {
  const rows = await rowsOf<{ kind: string; id: number }>(sql`
    UPDATE ${tasteQueue} SET queued_at = EXTRACT(EPOCH FROM now())::integer + ${QUEUE_LEASE}
    WHERE (kind, id) IN (
      SELECT kind, id FROM ${tasteQueue}
      WHERE queued_at <= EXTRACT(EPOCH FROM now())::integer
      ORDER BY queued_at LIMIT ${limit} FOR UPDATE SKIP LOCKED
    ) RETURNING kind, id`);
  return rows.map((r) => ({ kind: r.kind === "user" ? "user" : "artist", id: r.id }));
}

export async function done(kind: Kind, id: number) {
  await db.delete(tasteQueue).where(and(eq(tasteQueue.kind, kind), eq(tasteQueue.id, id)));
}

export async function refreshNorms(kind: Kind, ids: number[]) {
  if (!ids.length) return;
  const key = kind === "artist" ? userArtists.artistId : userArtists.userId;
  const norm = sql<number>`sqrt(SUM(${weight(userArtists.plays)} * ${weight(userArtists.plays)}))`;
  const rows = await db.select({ id: key, norm }).from(userArtists).where(inArray(key, ids)).groupBy(key);
  if (!rows.length) return;
  const at = now();
  await db
    .insert(tasteNorms)
    .values(rows.map((r) => ({ kind, id: r.id, norm: r.norm, computedAt: at })))
    .onConflictDoUpdate({
      target: [tasteNorms.kind, tasteNorms.id],
      set: { norm: sql`excluded.norm`, computedAt: at },
    });
}

/** Stored figures of one kind, without computing missing ones. */
export async function storedNorms(kind: string, ids: number[]): Promise<Map<number, number>> {
  if (!ids.length) return new Map();
  const rows = await db
    .select({ id: tasteNorms.id, norm: tasteNorms.norm })
    .from(tasteNorms)
    .where(and(eq(tasteNorms.kind, kind), inArray(tasteNorms.id, ids)));
  return new Map(rows.map((r) => [r.id, r.norm]));
}

/** Stored vector lengths, computing any that are missing. */
export async function norms(kind: Kind, ids: number[]): Promise<Map<number, number>> {
  if (!ids.length) return new Map();
  let found = await storedNorms(kind, ids);
  const absent = ids.filter((id) => !found.has(id));
  if (absent.length) {
    await refreshNorms(kind, absent);
    found = await storedNorms(kind, ids);
  }
  return found;
}

export async function saveNorm(kind: string, id: number, norm: number) {
  await db
    .insert(tasteNorms)
    .values({ kind, id, norm, computedAt: now() })
    .onConflictDoUpdate({ target: [tasteNorms.kind, tasteNorms.id], set: { norm, computedAt: now() } });
}

/** Only the artist's top `fans` listeners are read, so a hugely popular artist costs the same as a small one. */
export async function artistOverlap(artistId: number, fans: number, limit: number) {
  const rows = await rowsOf<{ id: number; dot: number; own: number; fans: number }>(sql`
    WITH fans AS (SELECT ${userArtists.userId} AS user_id, ${weight(userArtists.plays)} AS w FROM ${userArtists}
      WHERE ${userArtists.artistId} = ${artistId} ORDER BY ${userArtists.plays} DESC LIMIT ${fans}),
    top AS (
      SELECT fans.w, t.artist_id, ln(1 + t.plays) AS tw FROM fans
      CROSS JOIN LATERAL (
        SELECT y.artist_id, y.plays FROM ${userArtists} y WHERE y.user_id = fans.user_id AND y.artist_id != ${artistId}
        ORDER BY y.plays DESC LIMIT ${FAN_DEPTH}
      ) t)
    SELECT top.artist_id AS id, SUM(top.w * top.tw) AS dot, (SELECT sqrt(SUM(w * w)) FROM fans) AS own, (SELECT COUNT(*) FROM fans) AS fans
    FROM top GROUP BY top.artist_id ORDER BY dot DESC, top.artist_id LIMIT ${limit}`);
  return {
    own: rows[0]?.own ?? 0,
    fans: rows[0]?.fans ?? 0,
    others: rows.map((r) => ({ id: r.id, dot: r.dot })),
  };
}

export async function artistTagSets(ids: number[]): Promise<Map<number, Set<number>>> {
  const sets = new Map<number, Set<number>>();
  if (!ids.length) return sets;
  const rows = await db
    .selectDistinct({ artist: taggings.itemId, tag: taggings.tagId })
    .from(taggings)
    .where(and(eq(taggings.itemType, "artist"), inArray(taggings.itemId, ids)));
  for (const r of rows) {
    let s = sets.get(r.artist);
    if (!s) {
      s = new Set();
      sets.set(r.artist, s);
    }
    s.add(r.tag);
  }
  return sets;
}

/**
 * Each computed match is stored once, with the smaller id first, so both artists see it without a second row.
 * Matches that came with imported data are left alone.
 */
export async function saveSimilar(artistId: number, matches: { id: number; score: number }[]) {
  await transact(async (tx) => {
    await tx
      .delete(similarArtists)
      .where(
        and(
          or(eq(similarArtists.artistId, artistId), eq(similarArtists.similarId, artistId)),
          eq(similarArtists.source, "computed")
        )
      );
    if (!matches.length) return;
    await tx
      .insert(similarArtists)
      .values(
        matches.map((m) => ({
          artistId: Math.min(artistId, m.id),
          similarId: Math.max(artistId, m.id),
          score: m.score,
        }))
      )
      .onConflictDoUpdate({
        target: [similarArtists.artistId, similarArtists.similarId],
        set: { score: sql`excluded.score` },
        setWhere: eq(similarArtists.source, "computed"),
      });
  });
}

export async function similarIds(artistId: number, limit: number) {
  return rowsOf<{ id: number; score: number }>(sql`
    SELECT id, MAX(score) AS score FROM (
      SELECT ${similarArtists.similarId} AS id, ${similarArtists.score} AS score FROM ${similarArtists}
      WHERE ${similarArtists.artistId} = ${artistId}
      UNION ALL
      SELECT ${similarArtists.artistId} AS id, ${similarArtists.score} AS score FROM ${similarArtists}
      WHERE ${similarArtists.similarId} = ${artistId}
    ) pairs GROUP BY id ORDER BY score DESC, id LIMIT ${limit}`);
}

/** Each artist's `per` chart tracks, lead or credited, without one chart query per artist. */
export async function topTrackIdsByArtist(artistIds: number[], per: number): Promise<Map<number, number[]>> {
  const byArtist = new Map<number, number[]>();
  if (!artistIds.length) return byArtist;
  const rows = await rowsOf<{ artist: number; id: number }>(sql`
    WITH candidate_tracks AS MATERIALIZED (
      SELECT id, title, artist_id, base_listeners, base_playcount FROM ${tracks}
      WHERE artist_id IN (${idList(artistIds)})
      UNION
      SELECT id, title, artist_id, base_listeners, base_playcount FROM ${tracks}
      WHERE id IN (SELECT track_id FROM ${trackArtists} WHERE artist_id IN (${idList(artistIds)}))
    ),
    pairs AS (
      SELECT artist_id, id, title, base_listeners, base_playcount FROM candidate_tracks
      UNION
      SELECT ta.artist_id, t.id, t.title, t.base_listeners, t.base_playcount
      FROM candidate_tracks t JOIN ${trackArtists} ta ON ta.track_id = t.id AND ta.artist_id IN (${idList(artistIds)})
    ),
    totals AS (
      SELECT c.id AS track_id, x.pc, x.ls FROM candidate_tracks c
      CROSS JOIN LATERAL (
        SELECT SUM(ut.plays) AS pc, COUNT(*) AS ls FROM ${userTracks} ut WHERE ut.track_id = c.id
      ) x
      WHERE x.ls > 0
    ),
    ranked AS (
      SELECT p.artist_id AS artist, p.id, ROW_NUMBER() OVER (PARTITION BY p.artist_id
          ORDER BY p.base_listeners + COALESCE(totals.ls, 0) DESC, p.base_playcount + COALESCE(totals.pc, 0) DESC,
            p.title, p.id) AS r
      FROM pairs p LEFT JOIN totals ON totals.track_id = p.id
      WHERE p.base_listeners > 0 OR p.base_playcount > 0 OR totals.pc IS NOT NULL
    )
    SELECT artist, id FROM ranked WHERE r <= ${per} ORDER BY artist, r`);
  for (const { artist, id } of rows) {
    const ids = byArtist.get(artist);
    if (ids) ids.push(id);
    else byArtist.set(artist, [id]);
  }
  return byArtist;
}

export async function similarArtistRows(artistId: number, limit: number) {
  return rowsOf<{ id: number; name: string; image: string | null; match: number; listeners: number }>(sql`
    WITH matched AS (
      SELECT id, MAX(score) AS score FROM (
        SELECT ${similarArtists.similarId} AS id, ${similarArtists.score} AS score FROM ${similarArtists}
        WHERE ${similarArtists.artistId} = ${artistId}
        UNION ALL
        SELECT ${similarArtists.artistId} AS id, ${similarArtists.score} AS score FROM ${similarArtists}
        WHERE ${similarArtists.similarId} = ${artistId}
      ) pairs GROUP BY id ORDER BY score DESC, id LIMIT ${limit}
    ),
    counts AS (
      SELECT ${userArtists.artistId} AS id, COUNT(*) AS c FROM ${userArtists}
      WHERE ${userArtists.artistId} IN (SELECT id FROM matched) GROUP BY ${userArtists.artistId}
    )
    SELECT a.id, a.name, a.image_id AS image, matched.score AS match, a.base_listeners + COALESCE(counts.c, 0) AS listeners
    FROM matched JOIN ${artists} a ON a.id = matched.id LEFT JOIN counts ON counts.id = matched.id
    ORDER BY matched.score DESC, matched.id`);
}

export async function topWeights(userId: number, limit: number) {
  return db
    .select({ artist: userArtists.artistId, plays: userArtists.plays, w: sql<number>`${weight(userArtists.plays)}` })
    .from(userArtists)
    .where(eq(userArtists.userId, userId))
    .orderBy(desc(userArtists.plays), asc(userArtists.artistId))
    .limit(limit);
}

export async function topListeners(artistIds: number[], limit: number) {
  const byArtist = new Map<number, { user: number; w: number }[]>();
  if (!artistIds.length) return byArtist;
  const rows = await rowsOf<{ artist: number; user: number; w: number }>(sql`
    WITH open AS MATERIALIZED (SELECT ${users.id} FROM ${users} WHERE NOT ${users.privateListening})
    SELECT seed.artist, listener.user_id AS "user", ${weight(sql`listener.plays`)} AS w
    FROM (VALUES ${sql.join(
      artistIds.map((id) => sql`(${id}::integer)`),
      sql`, `
    )}) AS seed(artist)
    CROSS JOIN LATERAL (
      SELECT ua.user_id, ua.plays FROM ${userArtists} ua
      WHERE ua.artist_id = seed.artist AND ua.user_id IN (SELECT id FROM open)
      ORDER BY ua.plays DESC, ua.user_id
      LIMIT ${limit}
    ) listener
    ORDER BY seed.artist, listener.plays DESC, listener.user_id`);
  for (const { artist, user, w } of rows) {
    const listeners = byArtist.get(artist);
    if (listeners) listeners.push({ user, w });
    else byArtist.set(artist, [{ user, w }]);
  }
  return byArtist;
}

export async function userOverlap(userId: number, others: number[], depth: number): Promise<Map<number, number>> {
  if (!others.length) return new Map();
  const rows = await rowsOf<{ id: number; dot: number }>(sql`
    WITH mine AS (SELECT ${userArtists.artistId} AS artist_id, ${weight(userArtists.plays)} AS w FROM ${userArtists}
      WHERE ${userArtists.userId} = ${userId} ORDER BY ${userArtists.plays} DESC LIMIT ${depth})
    SELECT y.user_id AS id, SUM(mine.w * ln(1 + y.plays)) AS dot
    FROM mine JOIN ${userArtists} y ON y.artist_id = mine.artist_id
    WHERE y.user_id IN (${idList(others)}) GROUP BY y.user_id`);
  return new Map(rows.map((r) => [r.id, r.dot]));
}

export async function saveNeighbours(userId: number, matches: { id: number; score: number }[]) {
  await transact(async (tx) => {
    await tx.delete(userNeighbours).where(eq(userNeighbours.userId, userId));
    if (!matches.length) return;
    await tx
      .insert(userNeighbours)
      .values(matches.map((m) => ({ userId, neighbourId: m.id, score: m.score })))
      .onConflictDoNothing();
  });
}

export async function neighbourRows(userId: number, limit: number) {
  return db
    .select({
      ...publicCols,
      match: userNeighbours.score,
    })
    .from(userNeighbours)
    .innerJoin(users, eq(users.id, userNeighbours.neighbourId))
    .where(and(eq(userNeighbours.userId, userId), eq(users.privateListening, false), eq(users.banned, false)))
    .orderBy(desc(userNeighbours.score), asc(users.id))
    .limit(limit);
}

export async function neighbourScore(userId: number, neighbourId: number): Promise<number | null> {
  const [row] = await db
    .select({ score: userNeighbours.score })
    .from(userNeighbours)
    .innerJoin(users, eq(users.id, userNeighbours.neighbourId))
    .where(
      and(
        eq(userNeighbours.userId, userId),
        eq(userNeighbours.neighbourId, neighbourId),
        eq(users.privateListening, false),
        eq(users.banned, false)
      )
    );
  return row?.score ?? null;
}

type SharedArtist = { name: string; image: string | null; weight: number };

export async function sharedArtistsByNeighbour(userId: number, neighbourIds: number[], limit: number) {
  const byNeighbour = new Map<number, SharedArtist[]>();
  if (!neighbourIds.length) return byNeighbour;

  const rows = await rowsOf<SharedArtist & { neighbour_id: number }>(sql`
    WITH mine AS MATERIALIZED (
      SELECT artist_id, plays FROM ${userArtists}
      WHERE user_id = ${userId} ORDER BY plays DESC, artist_id LIMIT ${SHARED_DEPTH}
    )
    SELECT nb.neighbour_id, ar.name, ar.image_id AS image, top.weight
    FROM (VALUES ${sql.join(
      neighbourIds.map((id) => sql`(${id}::integer)`),
      sql`, `
    )}) AS nb(neighbour_id)
    CROSS JOIN LATERAL (
      SELECT LEAST(mine.plays, theirs.plays) AS weight, theirs.artist_id
      FROM mine JOIN ${userArtists} theirs ON theirs.user_id = nb.neighbour_id AND theirs.artist_id = mine.artist_id
      ORDER BY weight DESC, theirs.artist_id LIMIT ${limit}
    ) top
    JOIN ${artists} ar ON ar.id = top.artist_id
    ORDER BY nb.neighbour_id, top.weight DESC, top.artist_id`);

  for (const { neighbour_id, ...artist } of rows) {
    const shared = byNeighbour.get(neighbour_id);
    if (shared) shared.push(artist);
    else byNeighbour.set(neighbour_id, [artist]);
  }
  return byNeighbour;
}

export async function sharedArtists(a: number, b: number, limit = 5) {
  return rowsOf<SharedArtist>(sql`
    SELECT ar.name AS name, ar.image_id AS image, LEAST(x.plays, y.plays) AS weight FROM ${userArtists} x
      JOIN ${userArtists} y ON y.artist_id = x.artist_id AND y.user_id = ${b} JOIN ${artists} ar ON ar.id = x.artist_id
    WHERE x.user_id = ${a} ORDER BY weight DESC LIMIT ${limit}`);
}

/** Cosine similarity of two users' listening, worked out on the spot. */
export async function userSimilarity(a: number, b: number): Promise<number> {
  const [row] = await rowsOf<{ dot: number | null; na: number | null; nb: number | null }>(sql`
    SELECT (SELECT SUM(ln(1 + x.plays) * ln(1 + y.plays)) FROM ${userArtists} x JOIN ${userArtists} y ON y.user_id = ${b} AND y.artist_id = x.artist_id WHERE x.user_id = ${a}) AS dot,
      (SELECT SUM(ln(1 + plays) * ln(1 + plays)) FROM ${userArtists} WHERE user_id = ${a}) AS na,
      (SELECT SUM(ln(1 + plays) * ln(1 + plays)) FROM ${userArtists} WHERE user_id = ${b}) AS nb`);
  if (!row?.dot || !row.na || !row.nb) return 0;
  return Math.min(1, row.dot / Math.sqrt(row.na * row.nb));
}

export async function topLibraryArtists(userId: number, limit: number) {
  return db
    .select({ id: userArtists.artistId, name: artists.name, c: userArtists.plays })
    .from(userArtists)
    .innerJoin(artists, eq(artists.id, userArtists.artistId))
    .where(eq(userArtists.userId, userId))
    .orderBy(desc(userArtists.plays))
    .limit(limit);
}

/** Every artist the user has played at least `minPlays` times. */
export async function knownArtists(userId: number, minPlays: number) {
  return db
    .select({ id: userArtists.artistId })
    .from(userArtists)
    .where(and(eq(userArtists.userId, userId), gte(userArtists.plays, minPlays)));
}

export async function dislikes(userId: number) {
  return db
    .select({ kind: recDislikes.kind, id: recDislikes.itemId, artist: recDislikes.artistId, at: recDislikes.createdAt })
    .from(recDislikes)
    .where(eq(recDislikes.userId, userId));
}

const dislikeVersionKey = (userId: number) => `rec-dislikes:version:${userId}`;
export const dislikeVersion = (userId: number) => getJson<string>(dislikeVersionKey(userId));

export async function dismissedRecommendations(userId: number, limit: number, offset: number) {
  const scope = eq(recDislikes.userId, userId);
  const [items, [{ total }]] = await Promise.all([
    db
      .select({
        kind: sql<DislikeKind>`${recDislikes.kind}`,
        id: recDislikes.itemId,
        name: sql<DismissedRecommendation["name"]>`CASE ${recDislikes.kind}
          WHEN 'artist' THEN ${artists.name} WHEN 'album' THEN ${albums.title} ELSE ${tracks.title} END`,
        artist: artists.name,
        at: recDislikes.createdAt,
      })
      .from(recDislikes)
      .innerJoin(artists, eq(artists.id, recDislikes.artistId))
      .leftJoin(albums, and(eq(recDislikes.kind, "album"), eq(albums.id, recDislikes.itemId)))
      .leftJoin(tracks, and(eq(recDislikes.kind, "track"), eq(tracks.id, recDislikes.itemId)))
      .where(scope)
      .orderBy(desc(recDislikes.createdAt), recDislikes.kind, recDislikes.itemId)
      .limit(limit)
      .offset(offset),
    db.select({ total: count() }).from(recDislikes).where(scope),
  ]);
  return { items, total };
}

export async function setDislike(userId: number, kind: DislikeKind, itemId: number, artistId: number | null) {
  const key = and(eq(recDislikes.userId, userId), eq(recDislikes.kind, kind), eq(recDislikes.itemId, itemId));
  if (artistId !== null)
    await db.insert(recDislikes).values({ userId, kind, itemId, artistId, createdAt: now() }).onConflictDoNothing();
  else await db.delete(recDislikes).where(key);
  await setJson(dislikeVersionKey(userId), rid(12), 24 * 3600_000);
}

export async function similarFor(artistIds: number[]) {
  if (!artistIds.length) return [];
  return rowsOf<{ from: number; id: number; score: number }>(sql`
    SELECT ${similarArtists.artistId} AS "from", ${similarArtists.similarId} AS id, ${similarArtists.score} AS score
    FROM ${similarArtists} WHERE ${similarArtists.artistId} IN (${idList(artistIds)})
    UNION
    SELECT ${similarArtists.similarId} AS "from", ${similarArtists.artistId} AS id, ${similarArtists.score} AS score
    FROM ${similarArtists} WHERE ${similarArtists.similarId} IN (${idList(artistIds)})`);
}

export async function similarAmong(artistIds: number[]) {
  if (!artistIds.length) return [];
  return rowsOf<{ from: number; id: number; score: number }>(sql`
    SELECT ${similarArtists.artistId} AS "from", ${similarArtists.similarId} AS id, ${similarArtists.score} AS score
    FROM ${similarArtists}
    WHERE ${similarArtists.artistId} IN (${idList(artistIds)}) AND ${similarArtists.similarId} IN (${idList(artistIds)})`);
}

export async function artistCards(ids: number[]) {
  if (!ids.length) return [];
  return rowsOf<{ id: number; name: string; image: string | null; listeners: number }>(sql`
    SELECT a.id, a.name, a.image_id AS image, a.base_listeners + COALESCE(counts.c, 0) AS listeners
    FROM ${artists} a
    LEFT JOIN (
      SELECT ${userArtists.artistId} AS id, COUNT(*) AS c FROM ${userArtists}
      WHERE ${userArtists.artistId} IN (${idList(ids)}) GROUP BY ${userArtists.artistId}
    ) counts ON counts.id = a.id
    WHERE a.id IN (${idList(ids)})`);
}

/**
 * Artists played straight before or after this one by the same person (within `gap` seconds), from its latest
 * `sample` plays. Each person counts with diminishing returns, so one listener's habit does not swamp the rest.
 */
export async function sessionNeighbours(
  artistId: number,
  sample: number,
  gap: number
): Promise<{ total: number; rows: { id: number; w: number }[] }> {
  if (gap <= 0) return { total: 0, rows: [] };
  // Only edges from the last play of one second to the first of the next can score either sampled endpoint.
  const rows = await rowsOf<{ id: number; w: number }>(sql`
    WITH sampled AS (
      SELECT user_id, played_at FROM ${scrobbles}
      WHERE artist_id = ${artistId} ORDER BY played_at DESC LIMIT ${sample}
    ), samples AS (
      SELECT user_id, played_at, COUNT(*) AS plays FROM sampled GROUP BY user_id, played_at
    ), spans AS (
      SELECT user_id, unnest(range_agg(int8range(played_at::bigint - ${gap}, played_at::bigint + ${gap}, '[]'))) AS span
      FROM samples GROUP BY user_id
    ), adjacent AS (
      SELECT x.user_id, x.played_at, x.artist_id,
        LEAD(x.played_at) OVER w AS next_at, LEAD(x.artist_id) OVER w AS next_artist
      FROM spans
      JOIN ${scrobbles} x ON x.user_id = spans.user_id
        AND x.played_at >= lower(spans.span) AND x.played_at < upper(spans.span)
      WINDOW w AS (PARTITION BY x.user_id ORDER BY x.played_at, x.id)
    ), per_listener AS (
      SELECT nb.artist_id, a.user_id, SUM(s.plays)::bigint AS n
      FROM adjacent a
      CROSS JOIN LATERAL (VALUES (a.played_at, a.next_artist), (a.next_at, a.artist_id)) nb(sample_at, artist_id)
      JOIN samples s ON s.user_id = a.user_id AND s.played_at = nb.sample_at
      WHERE a.next_at > a.played_at AND a.next_at::bigint - a.played_at <= ${gap} AND nb.artist_id != ${artistId}
      GROUP BY nb.artist_id, a.user_id
    )
    SELECT artist_id AS id, SUM(ln(1 + n)) AS w FROM per_listener GROUP BY artist_id`);
  return { total: rows.reduce((t, r) => t + r.w, 0), rows };
}

/** Each play counts less the older it is (`scale` seconds to fall to 1/e). */
export async function recentWeights(userId: number, since: number, scale: number, cap: number) {
  return rowsOf<{ id: number; w: number; name: string | null }>(sql`
    WITH weights AS (
      SELECT artist_id AS id, SUM(exp(-(${now()} - played_at) / ${scale}::double precision)) AS w FROM
      (SELECT artist_id, played_at FROM ${scrobbles} WHERE user_id = ${userId} AND played_at >= ${since} ORDER BY played_at DESC LIMIT ${cap}) recent
      GROUP BY artist_id
    )
    SELECT weights.id, weights.w, a.name FROM weights
    LEFT JOIN ${userArtists} ua ON ua.user_id = ${userId} AND ua.artist_id = weights.id
    LEFT JOIN ${artists} a ON a.id = ua.artist_id`);
}

/** The top artists of a user's closest neighbours, weighted by how close each neighbour is. */
export async function neighbourArtists(userId: number, neighbours: number, per: number) {
  return rowsOf<{ id: number; w: number }>(sql`
    WITH nb AS (SELECT n.neighbour_id AS id, n.score FROM ${userNeighbours} n
      JOIN ${users} u ON u.id = n.neighbour_id AND u.private_listening = false
      WHERE n.user_id = ${userId} ORDER BY n.score DESC LIMIT ${neighbours}),
    top AS MATERIALIZED (
      SELECT nb.score, t.artist_id, t.plays FROM nb
      CROSS JOIN LATERAL (
        SELECT ua.artist_id, ua.plays FROM ${userArtists} ua WHERE ua.user_id = nb.id
        ORDER BY ua.plays DESC, ua.artist_id LIMIT ${per}
      ) t)
    SELECT top.artist_id AS id, SUM(top.score * ln(1 + top.plays)) AS w FROM top GROUP BY top.artist_id`);
}

export async function neighbourCount(userId: number): Promise<number> {
  const rows = await db
    .select({ c: sql<number>`COUNT(*)` })
    .from(userNeighbours)
    .innerJoin(users, eq(users.id, userNeighbours.neighbourId))
    .where(and(eq(userNeighbours.userId, userId), eq(users.privateListening, false)));
  return rows[0]?.c ?? 0;
}

// a track played once is still worth suggesting
const TRACK_KNOWN = 2;

/** Tracks a user's closest neighbours play most that the user has not really heard. */
export async function neighbourTracks(userId: number, neighbours: number, per: number) {
  return rowsOf<{ id: number; artist: number; w: number }>(sql`
    WITH nb AS (SELECT n.neighbour_id AS id, n.score FROM ${userNeighbours} n
      JOIN ${users} u ON u.id = n.neighbour_id AND u.private_listening = false
      WHERE n.user_id = ${userId} ORDER BY n.score DESC LIMIT ${neighbours}),
    top AS MATERIALIZED (
      SELECT nb.score, t.track_id, t.plays FROM nb
      CROSS JOIN LATERAL (
        SELECT ut.track_id, ut.plays FROM ${userTracks} ut WHERE ut.user_id = nb.id
        ORDER BY ut.plays DESC, ut.track_id LIMIT ${per}
      ) t)
    SELECT tr.id AS id, tr.artist_id AS artist, SUM(top.score * ln(1 + top.plays)) AS w
    FROM top JOIN ${tracks} tr ON tr.id = top.track_id
    WHERE NOT EXISTS (SELECT 1 FROM ${userTracks} m WHERE m.user_id = ${userId} AND m.track_id = top.track_id AND m.plays >= ${TRACK_KNOWN})
    GROUP BY tr.id, tr.artist_id`);
}

/** Each artist's `per` most heard tracks that the user has not really heard. */
export async function unplayedTopTracks(artistIds: number[], userId: number, per: number) {
  if (!artistIds.length) return [];
  return rowsOf<{ id: number; artist: number; r: number }>(sql`
    WITH candidates AS (
      SELECT id, artist_id, base_listeners FROM ${tracks} WHERE artist_id IN (${idList(artistIds)})
    ),
    counts AS (
      SELECT ut.track_id, COUNT(*) AS listeners FROM ${userTracks} ut
      JOIN candidates c ON c.id = ut.track_id GROUP BY ut.track_id
    ),
    ranked AS (
      SELECT c.id, c.artist_id AS artist, ROW_NUMBER() OVER (
        PARTITION BY c.artist_id ORDER BY c.base_listeners + COALESCE(counts.listeners, 0) DESC, c.id
      ) AS r
      FROM candidates c
      LEFT JOIN counts ON counts.track_id = c.id
      LEFT JOIN ${userTracks} mine ON mine.user_id = ${userId} AND mine.track_id = c.id AND mine.plays >= ${TRACK_KNOWN}
      WHERE mine.track_id IS NULL
    )
    SELECT id, artist, r FROM ranked WHERE r <= ${per}`);
}

export async function trackCards(ids: number[], viewerId: number): Promise<TopTrack[]> {
  if (!ids.length) return [];
  const tallies = db
    .select({
      k: sql<number>`${userTracks.trackId}`.as("k"),
      ls: count().as("ls"),
      pc: sql<number>`SUM(${userTracks.plays})`.as("pc"),
    })
    .from(userTracks)
    .where(inArray(userTracks.trackId, ids))
    .groupBy(userTracks.trackId)
    .as("x");
  const page = await db
    .select({
      id: tracks.id,
      title: tracks.title,
      duration: tracks.duration,
      artist: artists.name,
      album: albums.title,
      image: trackImage(),
      playcount: sql<number>`${tracks.basePlaycount} + COALESCE(${tallies.pc}, 0)`,
      listeners: sql<number>`${tracks.baseListeners} + COALESCE(${tallies.ls}, 0)`,
      loved: lovedBy(viewerId),
    })
    .from(tracks)
    .innerJoin(artists, eq(artists.id, tracks.artistId))
    .leftJoin(albums, eq(albums.id, tracks.albumId))
    .leftJoin(tallies, eq(tallies.k, tracks.id))
    .where(inArray(tracks.id, ids));
  return page;
}

type ModelInfo = { at: number; k: number; quality: number };

export async function modelInfo(): Promise<ModelInfo | null> {
  const value = await getMeta("taste_model");
  if (value === null) return null;
  try {
    return JSON.parse(value) as ModelInfo;
  } catch {
    return null;
  }
}

const floats = (b: Uint8Array) => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

type ArtistVectors = { at: number; ids: number[]; vecs: Float32Array };
let decodedVectors: ArtistVectors | null = null;

/** Decoded artist factors, kept until the model changes. */
export async function artistVectors(at: number, k: number): Promise<ArtistVectors> {
  if (decodedVectors?.at === at) return decodedVectors;
  const rows = await db
    .select({ id: tasteFactors.id, vec: tasteFactors.vec })
    .from(tasteFactors)
    .where(eq(tasteFactors.kind, "artist"))
    .orderBy(asc(tasteFactors.id));
  const ids = rows.map((r) => r.id);
  const vecs = new Float32Array(rows.length * k);
  rows.forEach((r, i) => vecs.set(floats(r.vec).subarray(0, k), i * k));
  decodedVectors = { at, ids, vecs };
  return decodedVectors;
}

export async function userVector(userId: number): Promise<Float32Array | null> {
  const rows = await db
    .select({ vec: tasteFactors.vec })
    .from(tasteFactors)
    .where(and(eq(tasteFactors.kind, "user"), eq(tasteFactors.id, userId)));
  return rows[0] ? floats(rows[0].vec) : null;
}

/** The newest scrobble id, to tell when there is enough new listening to retrain. */
export async function scrobbleMark(): Promise<number> {
  return (await db.select({ id: maxScrobbleId }).from(scrobbles))[0]?.id ?? 0;
}

export async function getMeta(key: string): Promise<string | null> {
  return (await db.select({ value: meta.value }).from(meta).where(eq(meta.key, key)))[0]?.value ?? null;
}

export async function saveMeta(key: string, value: string) {
  await db.insert(meta).values({ key, value }).onConflictDoUpdate({ target: meta.key, set: { value } });
}
