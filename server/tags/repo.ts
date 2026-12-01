import { and, count, countDistinct, desc, eq, inArray, lte, ne, sql } from "drizzle-orm";
import { db, transactRetry, type Tx } from "../db/client";
import { artists, taggings, tags, userArtists } from "../db/schema";
import { norm, now } from "../util";
import type { TagCount, TaggedArtist } from "../../shared/tags";

export async function topTags(type: string, id: number, limit = 10): Promise<TagCount[]> {
  const weight = sql<number>`SUM(${taggings.weight})`.as("count");
  return db
    .select({ name: tags.name, count: weight })
    .from(taggings)
    .innerJoin(tags, eq(tags.id, taggings.tagId))
    .where(and(eq(taggings.itemType, type), eq(taggings.itemId, id)))
    .groupBy(tags.id)
    .orderBy(desc(weight), tags.name)
    .limit(limit);
}

export async function topTagNamesByItem(type: string, ids: number[], limit: number): Promise<Map<number, string[]>> {
  const byItem = new Map<number, string[]>();
  if (!ids.length) return byItem;

  const rank = sql<number>`row_number() OVER (
    PARTITION BY ${taggings.itemId} ORDER BY SUM(${taggings.weight}) DESC, ${tags.name}
  )`.as("rank");
  const ranked = db
    .select({ itemId: taggings.itemId, name: tags.name, rank })
    .from(taggings)
    .innerJoin(tags, eq(tags.id, taggings.tagId))
    .where(and(eq(taggings.itemType, type), inArray(taggings.itemId, ids)))
    .groupBy(taggings.itemId, tags.id)
    .as("ranked_tags");
  const rows = await db
    .select({ itemId: ranked.itemId, name: ranked.name })
    .from(ranked)
    .where(lte(ranked.rank, limit))
    .orderBy(ranked.itemId, ranked.rank);

  for (const { itemId, name } of rows) {
    const names = byItem.get(itemId);
    if (names) names.push(name);
    else byItem.set(itemId, [name]);
  }
  return byItem;
}

// Tags are stored in their normalised form.
export async function getOrCreateTagTx(tx: Tx, name: string): Promise<number> {
  const n = norm(name);
  const [row] = await tx.select({ id: tags.id }).from(tags).where(eq(tags.nameNorm, n));
  if (row) return row.id;
  const [created] = await tx
    .insert(tags)
    .values({ name: n, nameNorm: n })
    .onConflictDoNothing({ target: tags.nameNorm })
    .returning({ id: tags.id });
  if (created) return created.id;
  const [existing] = await tx.select({ id: tags.id }).from(tags).where(eq(tags.nameNorm, n));
  return existing.id;
}

export async function myTags(userId: number | undefined, type: string, id: number): Promise<string[]> {
  if (!userId) return [];
  const rows = await db
    .select({ name: tags.name })
    .from(taggings)
    .innerJoin(tags, eq(tags.id, taggings.tagId))
    .where(and(eq(taggings.userId, userId), eq(taggings.itemType, type), eq(taggings.itemId, id)));
  return rows.map((r) => r.name);
}

export async function addTags(userId: number, type: string, id: number, names: string[]): Promise<void> {
  const normalized = [...new Set(names.map(norm))].sort();
  if (!normalized.length) return;

  await transactRetry(async (tx) => {
    await tx
      .insert(tags)
      .values(normalized.map((name) => ({ name, nameNorm: name })))
      .onConflictDoNothing({ target: tags.nameNorm });

    // A separate statement can see tags inserted by concurrent transactions that won the conflict.
    const rows = await tx
      .select({ tagId: tags.id })
      .from(tags)
      .where(inArray(tags.nameNorm, normalized))
      .orderBy(tags.id);

    const createdAt = now();
    await tx
      .insert(taggings)
      .values(rows.map(({ tagId }) => ({ userId, tagId, itemType: type, itemId: id, createdAt })))
      .onConflictDoNothing();
  });
}

export async function removeTag(userId: number, type: string, id: number, name: string): Promise<void> {
  const tagId = db
    .select({ id: tags.id })
    .from(tags)
    .where(eq(tags.nameNorm, norm(name)));
  await db
    .delete(taggings)
    .where(
      and(eq(taggings.userId, userId), eq(taggings.itemType, type), eq(taggings.itemId, id), eq(taggings.tagId, tagId))
    );
}

export async function taggedArtists(tagId: number, limit: number): Promise<TaggedArtist[]> {
  // Keep weight ties at the cutoff so listener totals can still break them.
  return db.execute<TaggedArtist>(sql`
    WITH candidates AS (
      SELECT ${artists.id} AS id, SUM(${taggings.weight}) AS weight
      FROM ${taggings}
      JOIN ${artists} ON ${artists.id} = ${taggings.itemId}
      WHERE ${taggings.tagId} = ${tagId} AND ${taggings.itemType} = 'artist'
      GROUP BY ${artists.id}
      ORDER BY weight DESC
      FETCH FIRST (${limit}) ROWS WITH TIES
    )
    , ranked AS (
      SELECT ${artists.id}, candidates.weight, ${artists.baseListeners} + ${artists.localListeners} AS listeners
      FROM candidates
      JOIN ${artists} ON ${artists.id} = candidates.id
      ORDER BY candidates.weight DESC, listeners DESC, ${artists.id}
      LIMIT ${limit}
    )
    SELECT ${artists.id}, ${artists.name}, ${artists.imageId} AS image,
      ranked.weight AS "tagCount", ranked.listeners,
      ${artists.basePlaycount} + COALESCE(SUM(${userArtists.plays}), 0) AS playcount
    FROM ranked
    JOIN ${artists} ON ${artists.id} = ranked.id
    LEFT JOIN ${userArtists} ON ${userArtists.artistId} = ranked.id
    GROUP BY ${artists.id}, ranked.weight, ranked.listeners
    ORDER BY ranked.weight DESC, ranked.listeners DESC, ${artists.id}
  `);
}

export const tagTally = (tagId: number): Promise<{ taggings: number; taggers: number }> =>
  db
    .select({ taggings: count(), taggers: countDistinct(taggings.userId) })
    .from(taggings)
    .where(eq(taggings.tagId, tagId))
    .then((rows) => rows[0] ?? { taggings: 0, taggers: 0 });

export const taggingCount = (tagId: number): Promise<number> => tagTally(tagId).then((row) => row.taggings);

export const taggerCount = (tagId: number): Promise<number> => tagTally(tagId).then((row) => row.taggers);

const RELATED_SOURCE_LIMIT = 200;

// Tags most often found on the same items as this one, weighted by the busiest items.
export async function relatedTags(tagId: number, limit: number): Promise<TagCount[]> {
  const items = db
    .select({ itemType: taggings.itemType, itemId: taggings.itemId, uses: count().as("source_uses") })
    .from(taggings)
    .where(eq(taggings.tagId, tagId))
    .groupBy(taggings.itemType, taggings.itemId)
    .orderBy(desc(sql`count(*)`), taggings.itemType, taggings.itemId)
    .limit(RELATED_SOURCE_LIMIT)
    .as("items");

  const neighbors = db
    .select({ tagId: taggings.tagId, uses: count().as("neighbor_uses") })
    .from(taggings)
    .where(and(eq(taggings.itemType, items.itemType), eq(taggings.itemId, items.itemId), ne(taggings.tagId, tagId)))
    .groupBy(taggings.tagId)
    .as("neighbors");

  // Preserve the count of tagging pairs without materializing the pairs.
  const shared = sql<number>`SUM(${items.uses} * ${neighbors.uses})`.mapWith(Number).as("count");
  return db
    .select({ name: tags.name, count: shared })
    .from(items)
    .innerJoinLateral(neighbors, sql`true`)
    .innerJoin(tags, eq(tags.id, neighbors.tagId))
    .groupBy(tags.id)
    .orderBy(desc(shared))
    .limit(limit);
}

// An exact match first, then names starting with `q`, then the most used.
export async function matchingTags(q: string, limit: number): Promise<TagCount[]> {
  const esc = q.replace(/[\\%_]/g, (m) => "\\" + m);
  const contains = sql`${tags.nameNorm} LIKE ${`%${esc}%`} ESCAPE '\\'`;
  const starts = sql`${tags.nameNorm} LIKE ${`${esc}%`} ESCAPE '\\'`;
  return db
    .select({ name: tags.name, count: tags.useCount })
    .from(tags)
    .where(contains)
    .orderBy(desc(sql`(${eq(tags.nameNorm, q)})`), desc(sql`(${starts})`), desc(tags.useCount), tags.name)
    .limit(limit);
}

export async function recentTags(userId: number, limit: number): Promise<TagCount[]> {
  // Walk the index from the last match so skipped taggings are never scanned again.
  return db.execute<TagCount>(sql`
    WITH RECURSIVE recent(tag_id, created_at, seen) AS (
      (
        SELECT ${taggings.tagId}, ${taggings.createdAt}, ARRAY[${taggings.tagId}]
        FROM ${taggings}
        WHERE ${taggings.userId} = ${userId}
        ORDER BY ${taggings.createdAt} DESC, ${taggings.tagId} DESC
        LIMIT LEAST(${limit}, 1)
      )
      UNION ALL
      SELECT next.tag_id, next.created_at, array_append(recent.seen, next.tag_id)
      FROM recent
      CROSS JOIN LATERAL (
        SELECT ${taggings.tagId}, ${taggings.createdAt}
        FROM ${taggings}
        WHERE ${taggings.userId} = ${userId}
          AND (${taggings.createdAt}, ${taggings.tagId}) < (recent.created_at, recent.tag_id)
          AND ${taggings.tagId} <> ALL(recent.seen)
        ORDER BY ${taggings.createdAt} DESC, ${taggings.tagId} DESC
        LIMIT 1
      ) AS next
      WHERE cardinality(recent.seen) < ${limit}
    )
    SELECT ${tags.name}, ${tags.useCount} AS count
    FROM recent
    JOIN ${tags} ON ${tags.id} = recent.tag_id
    ORDER BY recent.created_at DESC, recent.tag_id DESC
  `);
}

export async function popularTags(limit: number): Promise<TagCount[]> {
  return db
    .select({ name: tags.name, count: tags.useCount })
    .from(tags)
    .orderBy(desc(tags.useCount), tags.name)
    .limit(limit);
}
