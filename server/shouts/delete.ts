import { and, eq, notExists } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Tx } from "../db/client";
import { shouts } from "../db/schema";

const replies = alias(shouts, "replies");

export async function deleteShoutTx(tx: Tx, id: number): Promise<void> {
  // Replies take a key-share lock on their parent, so lock it before checking for children.
  const [shout] = await tx.select({ id: shouts.id }).from(shouts).where(eq(shouts.id, id)).limit(1).for("update");
  if (!shout) return;
  const deleted = await tx
    .delete(shouts)
    .where(
      and(eq(shouts.id, id), notExists(tx.select({ id: replies.id }).from(replies).where(eq(replies.parentId, id))))
    )
    .returning({ id: shouts.id });
  if (deleted.length === 0) {
    await tx.update(shouts).set({ body: "", deleted: true }).where(eq(shouts.id, id));
  }
}
