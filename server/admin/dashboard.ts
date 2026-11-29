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
import type { Dashboard, DatabaseActivity, Ok } from "../../shared/admin";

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

router.get<DatabaseActivity[]>("/api/admin/database-activity", async (c) => {
  owner(c);
  adminOnly(c);
  return pg<DatabaseActivity[]>`
    SELECT query_id::text AS "queryId", backend_type AS "backendType",
           wait_event_type AS "waitType", count(*)::int AS processes,
           max(ceil(extract(epoch FROM statement_timestamp() - query_start)))::int AS "oldestSeconds"
    FROM pg_stat_activity
    WHERE datname = current_database() AND backend_type IN ('client backend', 'parallel worker')
      AND state = 'active' AND pid <> pg_backend_pid()
    GROUP BY query_id, backend_type, wait_event_type
    ORDER BY "oldestSeconds" DESC NULLS LAST, processes DESC
    LIMIT 25
  `;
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
