import { mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { Router, fail } from "../http";
import { adminOnly, owner, staff } from "../guards";
import { pg } from "../db/client";
import { now } from "../util";
import { auditRows } from "../site/repo";
import { audit } from "../site/audit";
import { activity, newestUsers, totals } from "./dashboard.repo";
import { mailStats } from "../mail/routes";
import type { Dashboard, DatabaseActivity, DatabaseSnapshot, Ok } from "../../shared/admin";

export const router = new Router({ jsonOnly: true });
const DAY = 86400;

router.post<Ok>("/api/admin/database-restart", async (c) => {
  owner(c);
  const admin = adminOnly(c);
  const directory = process.env.DATABASE_RESTART_QUEUE;
  if (!directory) return fail(503, "databaseRestartUnavailable");
  const pending = join(directory, "database-restart.pending");
  const handled = await stat(join(directory, "database-restart.handled")).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (handled) return fail(409, "databaseRestartPending");
  await audit(admin, { action: "database.restart.request", targetType: "site" });
  try {
    await mkdir(pending);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return fail(409, "databaseRestartPending");
    throw error;
  }
  return { ok: true };
});

router.get<DatabaseSnapshot>("/api/admin/database-activity", async (c) => {
  owner(c);
  adminOnly(c);
  const rows = await pg<(DatabaseActivity & { computeQueryId: string })[]>`
    SELECT current_setting('compute_query_id') AS "computeQueryId",
           pid, query_id::text AS "queryId", backend_type AS "backendType", state,
           CASE WHEN query_id IS NULL THEN md5(nullif(query, '')) END AS fingerprint,
           wait_event_type AS "waitType", wait_event AS "waitEvent",
           CASE WHEN wait_event_type = 'Lock' THEN pg_blocking_pids(pid) ELSE ARRAY[]::int[] END AS blockers,
           CASE WHEN state = 'active' THEN round(extract(epoch FROM statement_timestamp() - query_start), 1)::float8 END AS "querySeconds",
           round(extract(epoch FROM statement_timestamp() - xact_start), 1)::float8 AS "transactionSeconds"
    FROM pg_stat_activity
    WHERE datname = current_database() AND backend_type IN ('client backend', 'parallel worker')
      AND (state IN ('active', 'idle in transaction', 'idle in transaction (aborted)') OR pid = pg_backend_pid())
    ORDER BY (pid = pg_backend_pid()) DESC, xact_start NULLS LAST, pid
    LIMIT 51
  `;
  const [observer, ...sessions] = rows;
  return { computeQueryId: observer.computeQueryId, sessions };
});

router.get<Dashboard>("/api/admin/dashboard", async (c) => {
  staff(c);
  const t = now();
  const today = Math.floor(t / DAY) * DAY;
  return {
    totals: await totals(t),
    series: await activity(today - 29 * DAY, 30),
    recentUsers: await newestUsers(8),
    recentActions: await auditRows(undefined, 10, 0),
    mail30: await mailStats(t - 30 * DAY),
  };
});
