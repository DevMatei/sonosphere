import { and, count, eq, gt, sql } from "drizzle-orm";
import { db, transact } from "../db/client";
import { reports, users } from "../db/schema";
import { notifyWatched } from "../discord/repo";
import { now } from "../util";

const total = async (rows: PromiseLike<{ c: number }[]>) => (await rows)[0]?.c ?? 0;

export const filedSince = (reporterId: number, since: number): Promise<number> =>
  total(
    db
      .select({ c: count() })
      .from(reports)
      .where(and(eq(reports.reporterId, reporterId), gt(reports.createdAt, since)))
  );

export type Filing = { reason: string; detail: string; snapshot: string };

/** Updates the reporter's own open report of the same thing if there is one. */
export async function fileReport(reporterId: number, targetType: string, targetId: number, filing: Filing) {
  await db
    .insert(reports)
    .values({ reporterId, targetType, targetId, ...filing, createdAt: now() })
    .onConflictDoUpdate({
      target: [reports.reporterId, reports.targetType, reports.targetId],
      targetWhere: sql`${reports.status} = 'open'`,
      set: filing,
    });
}

export async function setSuspended(userId: number, suspended: boolean): Promise<void> {
  await transact(async (tx) => {
    await tx.update(users).set({ suspended }).where(eq(users.id, userId));
    await notifyWatched(tx, userId);
  });
}
