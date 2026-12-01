import { and, asc, eq, inArray, sql, type SQLWrapper } from "drizzle-orm";
import { db } from "../db/client";
import { dmGroupReactions, dmReactions } from "../db/schema";
import { fail } from "../http";
import { attempt } from "../kv";
import { now } from "../util";
import { DM_REACTIONS, type DmReaction } from "../../shared/dm";

const tables = { dm: dmReactions, group: dmGroupReactions };
type Kind = keyof typeof tables;

export async function reactionsOf(kind: Kind, ids: number[] | SQLWrapper): Promise<Map<number, DmReaction[]>> {
  const out = new Map<number, DmReaction[]>();
  if (Array.isArray(ids) && !ids.length) return out;
  const t = tables[kind];
  const rows = await db
    .select({ messageId: t.messageId, userId: t.userId, emoji: t.emoji })
    .from(t)
    .where(inArray(t.messageId, ids))
    .orderBy(asc(t.createdAt));
  for (const r of rows) {
    const list = out.get(r.messageId) ?? [];
    const found = list.find((x) => x.emoji === r.emoji);
    if (found) found.users.push(r.userId);
    else list.push({ emoji: r.emoji, users: [r.userId] });
    out.set(r.messageId, list);
  }
  return out;
}

export async function checkReaction(userId: number, emoji: unknown): Promise<string> {
  const picked = DM_REACTIONS.find((e) => e === emoji) ?? fail(400, "pickOneReactions");
  if (!(await attempt(`dm-react:${userId}`, 60, 60_000))) fail(429, "youreReactingTooQuickly");
  return picked;
}

export async function toggle(kind: Kind, messageId: number, userId: number, emoji: string): Promise<DmReaction[]> {
  const t = tables[kind];
  const removed = db.$with("removed_reaction").as(
    db
      .delete(t)
      .where(and(eq(t.messageId, messageId), eq(t.userId, userId), eq(t.emoji, emoji)))
      .returning({ emoji: t.emoji })
  );
  await db
    .with(removed)
    .insert(t)
    .select(sql`select ${messageId}::integer, ${userId}::integer, ${emoji}::text, ${now()}::integer
      where not exists (select 1 from ${removed})`)
    .onConflictDoNothing();
  // Read after the write so a concurrent insert that won the conflict is visible too.
  return (await reactionsOf(kind, [messageId])).get(messageId) ?? [];
}
