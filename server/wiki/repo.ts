import { and, desc, eq, lt, sql } from "drizzle-orm";
import { db, transact } from "../db/client";
import { users, wikiLocks, wikis, wikiVersions } from "../db/schema";
import { first, now } from "../util";
import type { WikiHistory, WikiRevision, WikiVersion } from "../../shared/wiki";

type WikiLock = {
  itemType: string;
  itemId: number;
  lockedById: number | null;
  lockedBy: string | null;
  reason: string;
  createdAt: number;
};

export const latestWiki = (type: string, id: number): Promise<WikiVersion | null> =>
  first(
    db
      .select({ content: wikis.content, version: wikis.version, createdAt: wikis.createdAt, author: users.username })
      .from(wikis)
      .leftJoin(users, eq(users.id, wikis.authorId))
      .where(and(eq(wikis.itemType, type), eq(wikis.itemId, id)))
      .orderBy(desc(wikis.version))
      .limit(1)
  );

export const wikiLock = (type: string, id: number): Promise<WikiLock | null> =>
  first(
    db
      .select({
        itemType: wikiLocks.itemType,
        itemId: wikiLocks.itemId,
        lockedById: wikiLocks.lockedBy,
        lockedBy: users.username,
        reason: wikiLocks.reason,
        createdAt: wikiLocks.createdAt,
      })
      .from(wikiLocks)
      .leftJoin(users, eq(users.id, wikiLocks.lockedBy))
      .where(and(eq(wikiLocks.itemType, type), eq(wikiLocks.itemId, id)))
      .limit(1)
  );

export async function wikiHistory(
  type: string,
  id: number,
  limit: number,
  before?: number
): Promise<WikiHistory["versions"]> {
  const excerpt = 500;
  const abbreviated = before === undefined ? sql`row_number() over (order by ${wikis.version} desc) > 1` : sql`true`;
  return db
    .select({
      id: wikis.id,
      version: wikis.version,
      content: sql<string>`case when ${abbreviated} then left(${wikis.content}, ${excerpt}) else ${wikis.content} end`,
      truncated: sql<boolean>`(${abbreviated}) and length(${wikis.content}) > ${excerpt}`,
      createdAt: wikis.createdAt,
      author: users.username,
    })
    .from(wikis)
    .leftJoin(users, eq(users.id, wikis.authorId))
    .where(
      and(eq(wikis.itemType, type), eq(wikis.itemId, id), before === undefined ? undefined : lt(wikis.version, before))
    )
    .orderBy(desc(wikis.version))
    .limit(limit);
}

export const wikiRevision = (type: string, id: number, version: number): Promise<WikiRevision | null> =>
  first(
    db
      .select({
        id: wikis.id,
        version: wikis.version,
        content: wikis.content,
        createdAt: wikis.createdAt,
        author: users.username,
      })
      .from(wikis)
      .leftJoin(users, eq(users.id, wikis.authorId))
      .where(and(eq(wikis.itemType, type), eq(wikis.itemId, id), eq(wikis.version, version)))
      .limit(1)
  );

export type WikiAddResult = WikiVersion | "locked" | "conflict" | "missing";

export async function addWikiVersion(
  type: string,
  id: number,
  source: string | { version: number },
  authorId: number,
  base?: number,
  staff = false
): Promise<WikiAddResult> {
  return transact(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(727003, hashtext(${type} || ':' || ${id}))`);
    if (!staff) {
      const [lock] = await tx
        .select({ type: wikiLocks.itemType })
        .from(wikiLocks)
        .where(and(eq(wikiLocks.itemType, type), eq(wikiLocks.itemId, id)))
        .limit(1);
      if (lock) return "locked";
    }
    const [row] = await tx
      .select({ v: sql<number>`COALESCE(MAX(${wikis.version}), 0)` })
      .from(wikis)
      .where(and(eq(wikis.itemType, type), eq(wikis.itemId, id)));
    const top = Number(row?.v ?? 0);
    if (base !== undefined && base !== top) return "conflict";
    let content: string;
    if (typeof source === "string") {
      content = source;
    } else {
      const [original] = await tx
        .select({ content: wikis.content })
        .from(wikis)
        .where(and(eq(wikis.itemType, type), eq(wikis.itemId, id), eq(wikis.version, source.version)))
        .for("share")
        .limit(1);
      if (!original) return "missing";
      content = original.content;
    }
    const [next] = await tx
      .insert(wikiVersions)
      .values({ itemType: type, itemId: id, version: top + 1 })
      .onConflictDoUpdate({
        target: [wikiVersions.itemType, wikiVersions.itemId],
        set: { version: sql`GREATEST(${wikiVersions.version}, ${top}) + 1` },
      })
      .returning({ version: wikiVersions.version });
    const [revision] = await tx
      .insert(wikis)
      .values({
        itemType: type,
        itemId: id,
        content,
        authorId,
        version: next!.version,
        createdAt: now(),
      })
      .returning({
        content: wikis.content,
        version: wikis.version,
        createdAt: wikis.createdAt,
        author: sql<string | null>`(SELECT ${users.username} FROM ${users} WHERE ${users.id} = ${wikis.authorId})`,
      });
    return revision!;
  });
}
