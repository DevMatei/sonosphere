import { and, asc, count, desc, eq, inArray, isNull, notExists, sql, type SQL } from "drizzle-orm";
import { db, transact, type Conn } from "../db/client";
import { albums, artists, blocks, events, journals, shouts, tags, tracks, users } from "../db/schema";
import { missing } from "../http";
import { publicCols, publicUser } from "../users/repo";
import { withCosmetics } from "../users/appearance";
import { first, now } from "../util";
import { SHOUT_REPLY_LIMIT, type Shout, type ShoutList, type ShoutPath } from "../../shared/shouts";
import type { ItemType } from "../../shared/catalog";
import { deleteShoutTx } from "./delete";

export type ShoutRow = typeof shouts.$inferSelect;

const wallItems = { artist: artists, album: albums, track: tracks, tag: tags, event: events };
type WallItem = keyof typeof wallItems;
export type ShoutWall =
  | { type: "user"; row: { id: number; shoutsEnabled: boolean } }
  | { type: "journal"; row: { id: number; userId: number } }
  | { type: WallItem | "image"; row: { id: number } };

export async function findWall(type: ItemType, id: number): Promise<ShoutWall | null> {
  if (type === "user") {
    const row = await first(
      db.select({ id: users.id, shoutsEnabled: users.shoutsEnabled }).from(users).where(eq(users.id, id))
    );
    return row && { type, row };
  }
  if (type === "journal") {
    const row = await first(
      db.select({ id: journals.id, userId: journals.userId }).from(journals).where(eq(journals.id, id))
    );
    return row && { type, row };
  }
  const item = wallItems[type];
  const row = await first(db.select({ id: item.id }).from(item).where(eq(item.id, id)));
  return row && { type, row };
}

function excludeBlockedAuthors(viewerId: number): SQL | undefined {
  if (viewerId === 0) return;
  return notExists(
    db
      .select({ id: blocks.blockedId })
      .from(blocks)
      .where(and(eq(blocks.blockerId, viewerId), eq(blocks.blockedId, shouts.authorId)))
  );
}

const single = async (rows: PromiseLike<{ c: number }[]>) => (await rows)[0]?.c ?? 0;

export async function shoutPath(
  type: string,
  id: number,
  viewerId: number,
  shoutId: number,
  limit: number
): Promise<ShoutPath> {
  const visibleAuthor = excludeBlockedAuthors(viewerId) ?? sql`true`;
  const rows = await db.execute<{ id: number; page: number; visible: boolean }>(sql`
    with recursive path as (
      select shouts.*, 0 as depth from shouts
      where id = ${shoutId} and target_type = ${type} and target_id = ${id}
      union all
      select shouts.*, path.depth + 1 from path join shouts on shouts.id = path.parent_id
      where shouts.target_type = ${type} and shouts.target_id = ${id}
    )
    select path.id,
      (${visibleAuthor} and (path.depth = 0 or not exists (
        select 1 from blocks where blocker_id = path.author_id and blocked_id = ${viewerId}
      ))) as visible,
      1 + (select count(*) from shouts
        where shouts.target_type = path.target_type and shouts.target_id = path.target_id
          and ${visibleAuthor} and (
            (path.parent_id is null and shouts.parent_id is null
              and (shouts.created_at, shouts.id) > (path.created_at, path.id))
            or (shouts.parent_id = path.parent_id
              and (shouts.created_at, shouts.id) < (path.created_at, path.id))
          )
      )::int / (case when path.parent_id is null then ${limit}::int else ${SHOUT_REPLY_LIMIT}::int end) as page
    from path join shouts on shouts.id = path.id
    order by path.depth desc
  `);
  return rows.every((row) => row.visible) ? rows.map(({ id, page }) => ({ id, page })) : [];
}

async function replyCounts(parentIds: number[], authorFilter: SQL | undefined): Promise<Map<number, number>> {
  const rows = await db
    .select({ id: shouts.parentId, c: count() })
    .from(shouts)
    .where(and(inArray(shouts.parentId, parentIds), authorFilter))
    .groupBy(shouts.parentId);
  const counts = new Map<number, number>();
  for (const row of rows) if (row.id !== null) counts.set(row.id, row.c);
  return counts;
}

export async function listShouts(
  type: string,
  id: number,
  viewerId: number,
  limit: number,
  offset: number,
  parentId: number | null = null
): Promise<Pick<ShoutList, "items" | "total">> {
  const authorFilter = excludeBlockedAuthors(viewerId);
  const filter = and(
    eq(shouts.targetType, type),
    eq(shouts.targetId, id),
    parentId === null ? isNull(shouts.parentId) : eq(shouts.parentId, parentId),
    authorFilter
  );
  const [page, total] = await Promise.all([
    listShoutRows(filter, parentId, limit, offset),
    single(db.select({ c: count() }).from(shouts).where(filter)),
  ]);
  if (page.length === 0) return { items: [], total };

  const [rows, counts] = await Promise.all([
    withCosmetics(page),
    replyCounts(
      page.map((r) => r.shoutId),
      authorFilter
    ),
  ]);
  const items: Shout[] = rows.map((r) => ({
    id: r.shoutId,
    body: r.deleted ? "" : r.body,
    createdAt: r.createdAt,
    editedAt: r.editedAt,
    author: publicUser(r),
    parentId: r.parentId,
    deleted: r.deleted,
    replyCount: counts.get(r.shoutId) ?? 0,
  }));
  return { items, total };
}

function listShoutRows(filter: SQL | undefined, parentId: number | null, limit: number, offset: number) {
  return db
    .select({
      shoutId: shouts.id,
      body: shouts.body,
      createdAt: shouts.createdAt,
      editedAt: shouts.editedAt,
      parentId: shouts.parentId,
      deleted: shouts.deleted,
      ...publicCols,
    })
    .from(shouts)
    .innerJoin(users, eq(users.id, shouts.authorId))
    .where(filter)
    .orderBy(
      parentId === null ? desc(shouts.createdAt) : asc(shouts.createdAt),
      parentId === null ? desc(shouts.id) : asc(shouts.id)
    )
    .limit(limit)
    .offset(offset);
}

export const shoutCount = (type: string, id: number): Promise<number> =>
  single(
    db
      .select({ c: count() })
      .from(shouts)
      .where(and(eq(shouts.targetType, type), eq(shouts.targetId, id)))
  );

const COUNT_TTL_MS = 60_000;
const MAX_CACHED_COUNTS = 4096;
const catalogCounts = new Map<string, { total: number; expiresAt: number }>();
const pendingCounts = new Map<string, Promise<number>>();

export async function catalogShoutCount(type: "artist" | "album" | "track", id: number): Promise<number> {
  const key = `${type}:${id}`;
  const cached = catalogCounts.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    catalogCounts.delete(key);
    catalogCounts.set(key, cached);
    return cached.total;
  }
  const pending = pendingCounts.get(key);
  if (pending) return pending;

  const flight = shoutCount(type, id)
    .then((total) => {
      const expiresAt = Date.now() + COUNT_TTL_MS;
      if (catalogCounts.size >= MAX_CACHED_COUNTS && !catalogCounts.has(key)) {
        catalogCounts.delete(catalogCounts.keys().next().value!);
      }
      catalogCounts.set(key, { total, expiresAt });
      return total;
    })
    .finally(() => pendingCounts.delete(key));
  pendingCounts.set(key, flight);
  return flight;
}

export const findShout = (id: number): Promise<ShoutRow | null> =>
  first(db.select().from(shouts).where(eq(shouts.id, id)).limit(1));

export async function addShout(
  authorId: number,
  type: string,
  id: number,
  body: string,
  parentId: number | null = null
): Promise<number> {
  const insert = async (conn: Conn): Promise<number> => {
    const [row] = await conn
      .insert(shouts)
      .values({ authorId, targetType: type, targetId: id, body, parentId, createdAt: now() })
      .returning({ id: shouts.id });
    if (!row) throw new Error("The post was not saved");
    return row.id;
  };

  if (type !== "event") return insert(db);

  return transact(async (tx) => {
    // Hold the event row until the shout is visible to a concurrent deletion.
    const [event] = await tx.select({ id: events.id }).from(events).where(eq(events.id, id)).for("key share");
    if (!event) return missing("eventNotFound");
    return insert(tx);
  });
}

/** The post keeps its place in the thread and its replies; only the text changes. */
export async function editShout(id: number, body: string): Promise<void> {
  await db
    .update(shouts)
    .set({ body, editedAt: now() })
    .where(and(eq(shouts.id, id), eq(shouts.deleted, false)));
}

export const deleteShout = (id: number): Promise<void> => transact((tx) => deleteShoutTx(tx, id));
