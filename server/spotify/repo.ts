import { and, asc, eq, isNull, lt, notExists, sql } from "drizzle-orm";
import { db, transact, type Conn } from "../db/client";
import { spotifyAuth, spotifyLinks, users } from "../db/schema";
import { notifyWatched } from "../discord/repo";

export type Link = typeof spotifyLinks.$inferSelect;
type NewLink = typeof spotifyLinks.$inferInsert;
export type PendingAuth = typeof spotifyAuth.$inferSelect;
type LinkIdentity = Pick<Link, "userId" | "spotifyId" | "createdAt">;
type LinkPatch = Partial<Omit<NewLink, "userId" | "spotifyId" | "createdAt">>;

export async function findLink(userId: number): Promise<Link | null> {
  const [link] = await db.select().from(spotifyLinks).where(eq(spotifyLinks.userId, userId));
  return link ?? null;
}

export async function playbackLink(userId: number): Promise<(LinkIdentity & Pick<Link, "broken">) | null> {
  const [link] = await db
    .select({
      userId: spotifyLinks.userId,
      spotifyId: spotifyLinks.spotifyId,
      createdAt: spotifyLinks.createdAt,
      broken: spotifyLinks.broken,
    })
    .from(spotifyLinks)
    .where(eq(spotifyLinks.userId, userId));
  return link ?? null;
}

export const sameLink = (a: LinkIdentity, b: LinkIdentity | null) =>
  !!b && a.userId === b.userId && a.spotifyId === b.spotifyId && a.createdAt === b.createdAt;

/** Linking again (same or another Spotify account) replaces the old link and starts importing afresh. */
export async function saveLink(row: NewLink): Promise<Link> {
  const { userId: _, ...rest } = row;
  const { createdAt, ...set } = rest;
  return transact(async (tx) => {
    const [link] = await tx
      .insert(spotifyLinks)
      .values(row)
      .onConflictDoUpdate({
        target: spotifyLinks.userId,
        set: { ...set, createdAt: sql`greatest(${createdAt}, ${spotifyLinks.createdAt} + 1)` },
      })
      .returning();
    await notifyWatched(tx, row.userId);
    return link!;
  });
}

export async function updateLink(link: LinkIdentity, set: LinkPatch): Promise<boolean> {
  async function update(conn: Conn) {
    const { recentSuccessAt, recentErrorAt } = set;
    const rows = await conn
      .update(spotifyLinks)
      .set({
        ...set,
        ...(recentSuccessAt == null
          ? {}
          : { recentSuccessAt: sql`greatest(${spotifyLinks.recentSuccessAt}, ${recentSuccessAt})` }),
        ...(recentErrorAt == null
          ? {}
          : { recentErrorAt: sql`greatest(${spotifyLinks.recentErrorAt}, ${recentErrorAt})` }),
      })
      .where(
        and(
          eq(spotifyLinks.userId, link.userId),
          eq(spotifyLinks.spotifyId, link.spotifyId),
          eq(spotifyLinks.createdAt, link.createdAt)
        )
      )
      .returning({ userId: spotifyLinks.userId });
    return rows.length > 0;
  }
  if (set.broken === undefined) return update(db);
  return transact(async (tx) => {
    const changed = await update(tx);
    if (changed) await notifyWatched(tx, link.userId);
    return changed;
  });
}

export async function dropLink(userId: number): Promise<boolean> {
  return transact(async (tx) => {
    const gone = await tx
      .delete(spotifyLinks)
      .where(eq(spotifyLinks.userId, userId))
      .returning({ id: spotifyLinks.userId });
    if (gone.length) await notifyWatched(tx, userId);
    return gone.length > 0;
  });
}

// banned accounts keep their link but are not polled
const working = () =>
  and(
    isNull(spotifyLinks.broken),
    notExists(
      db
        .select({ one: sql`1` })
        .from(users)
        .where(and(eq(users.id, spotifyLinks.userId), eq(users.banned, true)))
    )
  );

/** Working links whose recent plays are due by `at`, longest-waiting first. */
export const dueLinks = (at: number, limit: number): Promise<Link[]> =>
  db
    .select()
    .from(spotifyLinks)
    .where(and(working(), lt(spotifyLinks.recentAt, at)))
    .orderBy(asc(spotifyLinks.recentAt))
    .limit(limit);

export const workingLinks = (): Promise<Link[]> => db.select().from(spotifyLinks).where(working());

/** A bounded app pool for catalogue lookups, spread across apps that have waited longest. */
export const catalogueLinks = (limit: number): Promise<Link[]> =>
  db.select().from(spotifyLinks).where(working()).orderBy(asc(spotifyLinks.recentAt)).limit(limit);

/** Working links whose "now playing" check is due by `at`. */
export const playingDue = (at: number, limit: number): Promise<Link[]> =>
  db
    .select()
    .from(spotifyLinks)
    .where(and(working(), lt(spotifyLinks.playingAt, at)))
    .orderBy(asc(spotifyLinks.playingAt))
    .limit(limit);

export async function nextPollAt(): Promise<number | null> {
  const earliest = (column: typeof spotifyLinks.playingAt | typeof spotifyLinks.recentAt) =>
    db.select({ at: column }).from(spotifyLinks).where(working()).orderBy(asc(column)).limit(1);
  const [row] = await db.execute<{ at: number | null }>(sql`
    SELECT least((${earliest(spotifyLinks.playingAt)}), (${earliest(spotifyLinks.recentAt)})) AS at`);
  return row?.at ?? null;
}

export async function savePending(row: PendingAuth): Promise<void> {
  await db.insert(spotifyAuth).values(row);
}

export async function findPending(state: string): Promise<PendingAuth | null> {
  const [pending] = await db.select().from(spotifyAuth).where(eq(spotifyAuth.state, state));
  return pending ?? null;
}

/** Each pending sign-in can be used once. */
export async function takePending(state: string): Promise<PendingAuth | null> {
  const [pending] = await db.delete(spotifyAuth).where(eq(spotifyAuth.state, state)).returning();
  return pending ?? null;
}

export async function dropStalePending(before: number): Promise<void> {
  await db.delete(spotifyAuth).where(lt(spotifyAuth.createdAt, before));
}
