import { and, count, desc, eq, inArray, isNotNull, max, or, sql, type AnyColumn, type SQLWrapper } from "drizzle-orm";
import { db, transact } from "../db/client";
import { albums, artists, journals, reports, shouts, tags, tracks, users, wikiLocks, wikis } from "../db/schema";
import { like, norm, now } from "../util";
import type { AuditEntry } from "../site/audit";
import { closeReportsTx, removeContentTx } from "../moderation/repo";
import { auditTx } from "../site/audit";

export type ContentFilter = { author: string; term: string; locked?: boolean };
type Page = { limit: number; offset: number };

const contains = (column: AnyColumn, term: string) => sql`${column} LIKE ${like(term)} ESCAPE '\\'`;
const byAuthor = (f: ContentFilter) => (f.author ? eq(users.usernameNorm, norm(f.author)) : undefined);
const openReports = (type: string, ids: SQLWrapper) =>
  db
    .select({ id: reports.targetId, total: count().as("report_count") })
    .from(reports)
    .where(and(sql`${reports.status} = 'open'`, eq(reports.targetType, type), inArray(reports.targetId, ids)))
    .groupBy(reports.targetId)
    .as("open_reports");
const total = async (rows: PromiseLike<{ c: number }[]>) => (await rows)[0]?.c ?? 0;

const shoutWhere = (f: ContentFilter) => and(byAuthor(f), f.term ? contains(shouts.body, f.term) : undefined);

export function shoutRows(f: ContentFilter, pg: Page) {
  const page = db.$with("content_page").as(
    db
      .select({
        id: shouts.id,
        body: shouts.body,
        author: users.username,
        createdAt: shouts.createdAt,
        targetType: shouts.targetType,
        targetId: shouts.targetId,
      })
      .from(shouts)
      .innerJoin(users, eq(users.id, shouts.authorId))
      .where(shoutWhere(f))
      .orderBy(desc(shouts.createdAt), desc(shouts.id))
      .limit(pg.limit)
      .offset(pg.offset)
  );
  const reportCounts = openReports("shout", db.select({ id: page.id }).from(page));
  return db
    .with(page)
    .select({ ...page._.selectedFields, reports: sql<number>`coalesce(${reportCounts.total}, 0)` })
    .from(page)
    .leftJoin(reportCounts, eq(reportCounts.id, page.id))
    .orderBy(desc(page.createdAt), desc(page.id));
}

export const shoutCount = (f: ContentFilter) =>
  total(db.select({ c: count() }).from(shouts).innerJoin(users, eq(users.id, shouts.authorId)).where(shoutWhere(f)));

const journalWhere = (f: ContentFilter) =>
  and(byAuthor(f), f.term ? or(contains(journals.title, f.term), contains(journals.body, f.term)) : undefined);

export function journalRows(f: ContentFilter, pg: Page) {
  const page = db.$with("content_page").as(
    db
      .select({
        id: journals.id,
        title: journals.title,
        body: journals.body,
        author: users.username,
        createdAt: journals.createdAt,
        updatedAt: journals.updatedAt,
      })
      .from(journals)
      .innerJoin(users, eq(users.id, journals.userId))
      .where(journalWhere(f))
      .orderBy(desc(journals.createdAt), desc(journals.id))
      .limit(pg.limit)
      .offset(pg.offset)
  );
  const ids = db.select({ id: page.id }).from(page);
  const reportCounts = openReports("journal", ids);
  const commentCounts = db
    .select({ id: shouts.targetId, total: count().as("comment_count") })
    .from(shouts)
    .where(and(eq(shouts.targetType, "journal"), inArray(shouts.targetId, ids)))
    .groupBy(shouts.targetId)
    .as("journal_comments");
  return db
    .with(page)
    .select({
      ...page._.selectedFields,
      comments: sql<number>`coalesce(${commentCounts.total}, 0)`,
      reports: sql<number>`coalesce(${reportCounts.total}, 0)`,
    })
    .from(page)
    .leftJoin(commentCounts, eq(commentCounts.id, page.id))
    .leftJoin(reportCounts, eq(reportCounts.id, page.id))
    .orderBy(desc(page.createdAt), desc(page.id));
}

export const journalCount = (f: ContentFilter) =>
  total(
    db.select({ c: count() }).from(journals).innerJoin(users, eq(users.id, journals.userId)).where(journalWhere(f))
  );

const wikiLockJoin = and(eq(wikiLocks.itemType, wikis.itemType), eq(wikiLocks.itemId, wikis.itemId));

const wikiWhere = (f: ContentFilter) =>
  and(
    byAuthor(f),
    f.term ? contains(wikis.content, f.term) : undefined,
    f.locked ? isNotNull(wikiLocks.itemId) : undefined
  );

export function wikiRows(f: ContentFilter, pg: Page, excerptLength: number) {
  const page = db.$with("wiki_page").as(
    db
      .select({
        id: wikis.id,
        itemType: wikis.itemType,
        itemId: wikis.itemId,
        version: wikis.version,
        content: sql<string>`left(${wikis.content}, ${excerptLength + 1})`.as("content_prefix"),
        author: users.username,
        createdAt: wikis.createdAt,
        locked: sql<boolean>`${wikiLocks.itemId} is not null`.as("locked"),
      })
      .from(wikis)
      .leftJoin(users, eq(users.id, wikis.authorId))
      .leftJoin(wikiLocks, wikiLockJoin)
      .where(wikiWhere(f))
      .orderBy(desc(wikis.createdAt), desc(wikis.id))
      .limit(pg.limit)
      .offset(pg.offset)
  );
  const items = db.selectDistinct({ itemType: page.itemType, itemId: page.itemId }).from(page).as("wiki_items");
  // wiki_versions allocates numbers; its last allocated revision may have been deleted.
  const newest = db
    .select({ version: wikis.version })
    .from(wikis)
    .where(and(eq(wikis.itemType, items.itemType), eq(wikis.itemId, items.itemId)))
    .orderBy(desc(wikis.version))
    .limit(1)
    .as("wiki_latest");
  const latest = db
    .$with("wiki_page_latest")
    .as(
      db
        .select({ itemType: items.itemType, itemId: items.itemId, version: newest.version })
        .from(items)
        .innerJoinLateral(newest, sql`true`)
    );
  const reportCounts = db.$with("wiki_page_reports").as(
    db
      .select({ targetId: reports.targetId, total: count().as("total") })
      .from(reports)
      .innerJoin(page, eq(reports.targetId, page.id))
      .where(and(eq(reports.status, "open"), eq(reports.targetType, "wiki")))
      .groupBy(reports.targetId)
  );

  return db
    .with(page, latest, reportCounts)
    .select({
      id: page.id,
      itemType: page.itemType,
      itemId: page.itemId,
      version: page.version,
      content: page.content,
      author: page.author,
      createdAt: page.createdAt,
      latest: sql<boolean>`${page.version} = ${latest.version}`,
      locked: page.locked,
      reports: sql<number>`coalesce(${reportCounts.total}, 0)`.mapWith(Number),
    })
    .from(page)
    .innerJoin(latest, and(eq(page.itemType, latest.itemType), eq(page.itemId, latest.itemId)))
    .leftJoin(reportCounts, eq(page.id, reportCounts.targetId))
    .orderBy(desc(page.createdAt), desc(page.id));
}

export const wikiCount = (f: ContentFilter) =>
  total(
    db
      .select({ c: count() })
      .from(wikis)
      .leftJoin(users, eq(users.id, wikis.authorId))
      .leftJoin(wikiLocks, wikiLockJoin)
      .where(wikiWhere(f))
  );

export async function removeContent(
  kind: string,
  id: number,
  actor: { id: number; username: string },
  why: string,
  entry: (closedReports: number) => AuditEntry
): Promise<void> {
  await transact(async (tx) => {
    await removeContentTx(tx, kind, id, actor.id);
    const closed = await closeReportsTx(tx, kind, id, "content removed", actor.id, why);
    await auditTx(tx, actor, entry(closed));
  });
}

const WIKI_TABLES = { artist: artists, album: albums, track: tracks, tag: tags };
type WikiType = keyof typeof WIKI_TABLES;
export const isWikiType = (type: string): type is WikiType => Object.hasOwn(WIKI_TABLES, type);

export async function wikiItemExists(type: WikiType, id: number): Promise<boolean> {
  const table = WIKI_TABLES[type];
  const rows = await db.select({ id: table.id }).from(table).where(eq(table.id, id)).limit(1);
  return rows.length > 0;
}

export const wikiVersions = (type: string, id: number) =>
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
    .where(and(eq(wikis.itemType, type), eq(wikis.itemId, id)))
    .orderBy(desc(wikis.version));

export async function wikiRevision(id: number) {
  const [row] = await db.select().from(wikis).where(eq(wikis.id, id)).limit(1);
  return row ?? null;
}

export async function topVersion(type: string, id: number): Promise<number> {
  const [row] = await db
    .select({ v: max(wikis.version) })
    .from(wikis)
    .where(and(eq(wikis.itemType, type), eq(wikis.itemId, id)));
  return row?.v ?? 0;
}

export async function lockWiki(type: string, id: number, by: number, reason: string): Promise<void> {
  const lock = { lockedBy: by, reason, createdAt: now() };
  await transact(async (tx) => {
    // edits hold the same key, so a save either finished before the lock or sees it
    await tx.execute(sql`SELECT pg_advisory_xact_lock(727003, hashtext(${type} || ':' || ${id}))`);
    await tx
      .insert(wikiLocks)
      .values({ itemType: type, itemId: id, ...lock })
      .onConflictDoUpdate({ target: [wikiLocks.itemType, wikiLocks.itemId], set: lock });
  });
}

export async function unlockWiki(type: string, id: number): Promise<void> {
  await db.delete(wikiLocks).where(and(eq(wikiLocks.itemType, type), eq(wikiLocks.itemId, id)));
}

export const lockRows = () =>
  db
    .select({
      type: wikiLocks.itemType,
      id: wikiLocks.itemId,
      by: users.username,
      reason: wikiLocks.reason,
      at: wikiLocks.createdAt,
    })
    .from(wikiLocks)
    .leftJoin(users, eq(users.id, wikiLocks.lockedBy))
    .orderBy(desc(wikiLocks.createdAt));
