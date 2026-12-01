import { reportTarget } from "../moderation/repo";
import { bad, fail, missing, oneOf, type Viewer } from "../http";
import { audit } from "../site/audit";
import { now } from "../util";
import * as repo from "./repo";
import type { ReportReason } from "../../shared/reports";

const REASONS: readonly ReportReason[] = ["spam", "abuse", "inappropriate", "impersonation", "other"];
const HOURLY_LIMIT = 20;

type NewReport = { type: string; id: number; reason: string; detail: string };

export async function fileReport(reporter: Viewer, r: NewReport): Promise<void> {
  if (!oneOf(r.reason, REASONS)) bad("pickReason");
  const filed = await repo.filedSince(reporter.id, now() - 3600);
  if (filed >= HOURLY_LIMIT) fail(429, "thatsLotReportsHourTry");
  const t = (await reportTarget(r.type, r.id)) ?? missing("contentNotFound");
  // a direct message can only be reported by someone who is in that conversation
  if ((r.type === "dm" || r.type === "group") && !t.participants?.includes(reporter.id)) missing("contentNotFound");
  if (t.authorId === reporter.id) bad("cantReportOwnContent");
  // the snapshot keeps what was reported readable after the content itself is gone
  const snapshot = JSON.stringify({ author: t.author, text: t.text, whole: true, where: t.where, link: t.link });
  const filing = { reason: r.reason, detail: r.detail, snapshot };
  await repo.fileReport(reporter.id, r.type, r.id, filing);
}

export async function suspend(
  moderator: Viewer,
  target: { id: number; username: string; isAdmin: boolean },
  suspended: boolean
): Promise<void> {
  if (moderator.access) {
    const { accessFor } = await import("../access/service");
    const access = await accessFor(target.id);
    if (access.owner || access.permissions.includes("staff.access")) bad("moderatorsCantSuspended");
  }
  if (!moderator.access && suspended && target.isAdmin) bad("moderatorsCantSuspended");
  await repo.setSuspended(target.id, suspended);
  await audit(moderator, {
    action: suspended ? "user.suspend" : "user.unsuspend",
    targetType: "user",
    targetId: target.id,
    label: target.username,
    subjectId: target.id,
  });
}
