import { and, count, desc, eq, inArray, sql } from "drizzle-orm";
import { db, transact, type Tx } from "../db/client";
import { journals, shouts, users } from "../db/schema";
import { first, now } from "../util";

export type Journal = typeof journals.$inferSelect;
export type JournalListing = Omit<Journal, "body"> & { excerpt: string };
export type JournalText = { title: string; body: string };

const isJournalComment = eq(shouts.targetType, "journal");
const isCountedJournalComment = and(isJournalComment, eq(shouts.deleted, false));

export const journalsOf = (userId: number, limit: number, offset: number): Promise<Journal[]> =>
  db
    .select()
    .from(journals)
    .where(eq(journals.userId, userId))
    .orderBy(desc(journals.createdAt), desc(journals.id))
    .limit(limit)
    .offset(offset);

export async function journalsWithCommentCounts(userId: number, limit: number, offset: number) {
  const page = await db
    .select({
      id: journals.id,
      userId: journals.userId,
      title: journals.title,
      excerpt: sql<string>`left(${journals.body}, 400)`.as("excerpt"),
      createdAt: journals.createdAt,
      updatedAt: journals.updatedAt,
      total: sql<number>`count(*) over ()`.mapWith(Number).as("total"),
    })
    .from(journals)
    .where(eq(journals.userId, userId))
    .orderBy(desc(journals.createdAt), desc(journals.id))
    .limit(limit)
    .offset(offset);
  if (page.length === 0) {
    if (!offset) return { items: [], total: 0 };
    const [row] = await db.select({ total: count() }).from(journals).where(eq(journals.userId, userId));
    return { items: [], total: row?.total ?? 0 };
  }

  const ids = page.map((journal) => journal.id);
  const counts = await db
    .select({ journalId: shouts.targetId, comments: count() })
    .from(shouts)
    .where(and(isCountedJournalComment, inArray(shouts.targetId, ids)))
    .groupBy(shouts.targetId);
  const countsById = new Map(counts.map(({ journalId, comments }) => [journalId, comments]));

  return {
    items: page.map(({ total: _total, ...journal }) => ({
      ...journal,
      comments: countsById.get(journal.id) ?? 0,
    })),
    total: page[0]!.total,
  };
}

export const findJournal = (id: number): Promise<Journal | null> =>
  first(db.select().from(journals).where(eq(journals.id, id)).limit(1));

export const findJournalWithAuthor = (id: number) =>
  first(
    db
      .select({ journal: journals, author: users })
      .from(journals)
      .innerJoin(users, eq(users.id, journals.userId))
      .where(eq(journals.id, id))
      .limit(1)
  );

export const findOwnJournal = (id: number, userId: number): Promise<Journal | null> =>
  first(
    db
      .select()
      .from(journals)
      .where(and(eq(journals.id, id), eq(journals.userId, userId)))
      .limit(1)
  );

export const commentCount = (journalId: number): Promise<number> =>
  db.$count(shouts, and(isCountedJournalComment, eq(shouts.targetId, journalId)));

export async function createJournal(userId: number, text: JournalText): Promise<number> {
  const [row] = await db
    .insert(journals)
    .values({ userId, ...text, createdAt: now(), updatedAt: now() })
    .returning({ id: journals.id });
  if (!row) throw new Error("The post was not saved");
  return row.id;
}

export async function updateJournal(id: number, text: JournalText): Promise<void> {
  await db
    .update(journals)
    .set({ ...text, updatedAt: now() })
    .where(eq(journals.id, id));
}

export async function dropJournalTx(tx: Tx, id: number): Promise<void> {
  await tx.delete(shouts).where(and(isJournalComment, eq(shouts.targetId, id)));
  await tx.delete(journals).where(eq(journals.id, id));
}

export async function dropJournal(id: number): Promise<void> {
  await transact((tx) => dropJournalTx(tx, id));
}
