import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import type { ImportHistory, ImportJob, ImportRejection, ImportRow } from "../../shared/imports";
import type { ScrobbleResult } from "../../shared/listening";
import { db, type Conn } from "../db/client";
import { importJobs, importReceipts } from "../db/schema";
import { need } from "../guards";
import { int, missing, Router } from "../http";

const PAGE_SIZE = 20;
export const REJECTED_LIMIT = 1000;
const TERMINAL = ["done", "failed", "cancelled"];

export function scrobbleOutcome(row: ImportRow, result: ScrobbleResult) {
  if (result.accepted) return { row, outcome: "added" } as const;
  if (result.trackId !== undefined) return { row, outcome: "duplicate" } as const;
  return { row, outcome: "rejected", reason: result.reason } as const;
}

export type ImportOutcome =
  | { row: ImportRow; outcome: "added" | "duplicate" }
  | ({ outcome: "rejected" } & ImportRejection);

export async function saveOutcomes(tx: Conn, jobId: number, outcomes: ImportOutcome[]) {
  const changes = { added: 0, duplicates: 0, rejected: 0 };
  const rejectedRows: ImportRejection[] = [];
  let from: number | null = null;
  let to: number | null = null;
  for (const outcome of outcomes) {
    if (outcome.outcome === "rejected") {
      changes.rejected++;
      rejectedRows.push({ row: outcome.row, reason: outcome.reason });
      continue;
    }
    if (outcome.outcome === "added") changes.added++;
    else changes.duplicates++;
    const ts = outcome.row.timestamp;
    if (ts && Number.isSafeInteger(ts) && ts > 0 && ts <= 2147483647) {
      from = from === null ? ts : Math.min(from, ts);
      to = to === null ? ts : Math.max(to, ts);
    }
  }
  await saveImportReceipt(tx, jobId, changes, rejectedRows, from, to);
}

export async function saveImportReceipt(
  tx: Conn,
  jobId: number,
  counts: { added: number; duplicates: number; rejected: number },
  rejections: ImportRejection[] = [],
  from: number | null = null,
  to: number | null = null
) {
  const rejectedRows = rejections.slice(0, REJECTED_LIMIT);
  await tx
    .update(importReceipts)
    .set({
      added: sql`${importReceipts.added} + ${counts.added}`,
      duplicates: sql`${importReceipts.duplicates} + ${counts.duplicates}`,
      rejected: sql`${importReceipts.rejected} + ${counts.rejected}`,
      from: sql`least(${importReceipts.from}, ${from}::int)`,
      to: sql`greatest(${importReceipts.to}, ${to}::int)`,
      ...(rejectedRows.length > 0 && {
        rejectedRows: sql`CASE WHEN jsonb_array_length(${importReceipts.rejectedRows}) >= ${REJECTED_LIMIT}
          THEN ${importReceipts.rejectedRows}
          ELSE jsonb_path_query_array(${importReceipts.rejectedRows} || ${JSON.stringify(rejectedRows)}::jsonb,
            ${`$[0 to ${REJECTED_LIMIT - 1}]`}::jsonpath) END`,
      }),
    })
    .where(eq(importReceipts.jobId, jobId));
}

const jobId = (value: unknown) => {
  const id = int(value);
  return id !== null && id > 0 && id <= 2147483647 ? id : null;
};

export const importReceiptRoutes = new Router();

importReceiptRoutes.get<ImportHistory>("/api/import/history", async (c) => {
  const user = need(c);
  const before = jobId(c.q.get("before"));
  const rows = await db
    .select({
      id: importJobs.id,
      kind: sql<ImportJob["kind"]>`${importJobs.kind}`,
      status: sql<ImportJob["status"]>`${importJobs.status}`,
      lastfmUser: importJobs.lastfmUser,
      source: sql<ImportHistory["receipts"][number]["source"]>`${importReceipts.source}`,
      createdAt: importJobs.createdAt,
      added: sql<number>`coalesce(${importReceipts.added}, ${importJobs.accepted})`,
      duplicates: importReceipts.duplicates,
      rejected: importReceipts.rejected,
      from: importReceipts.from,
      to: importReceipts.to,
      downloadable: sql<number>`coalesce(jsonb_array_length(${importReceipts.rejectedRows}), 0)`,
    })
    .from(importJobs)
    .leftJoin(importReceipts, eq(importJobs.id, importReceipts.jobId))
    .where(
      and(
        eq(importJobs.userId, user.id),
        inArray(importJobs.status, TERMINAL),
        before ? lt(importJobs.id, before) : undefined
      )
    )
    .orderBy(desc(importJobs.id))
    .limit(PAGE_SIZE + 1);
  const receipts = rows.slice(0, PAGE_SIZE);
  return { receipts, next: rows.length > PAGE_SIZE ? receipts.at(-1)!.id : null };
});

importReceiptRoutes.get("/api/import/:id/rejected", async (c) => {
  const user = need(c);
  const id = jobId(c.params[0]) ?? missing("importNotFound");
  const [receipt] = await db
    .select({ rows: importReceipts.rejectedRows })
    .from(importReceipts)
    .innerJoin(importJobs, eq(importJobs.id, importReceipts.jobId))
    .where(and(eq(importJobs.id, id), eq(importJobs.userId, user.id), inArray(importJobs.status, TERMINAL)));
  if (!receipt?.rows.length) missing("importNotFound");
  return Response.json(receipt.rows, {
    headers: {
      "Cache-Control": "no-store",
      "Content-Disposition": `attachment; filename="import-${id}-rejected.json"`,
    },
  });
});
