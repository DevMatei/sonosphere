import { pageOf, reportTarget } from "../moderation/repo";
import { bad, fail, missing, oneOf, type Viewer } from "../http";
import { audit } from "../site/audit";
import { now } from "../util";
import * as repo from "./repo";
import type { ReportReason } from "../../shared/reports";

const REASONS: readonly ReportReason[] = ["spam", "abuse", "inappropriate", "impersonation", "other", "duplicate"];
const HOURLY_LIMIT = 20;

type NewReport = { type: string; id: number; reason: string; detail: string; duplicateOf?: number };

export async function fileReport(reporter: Viewer, r: NewReport): Promise<void> {
  if (!oneOf(r.reason, REASONS)) bad("pickReason");
  // an artist can only be reported as a duplicate, and only an artist can be
  if ((r.type === "artist") !== (r.reason === "duplicate")) bad("pickReason");
  const filed = await repo.filedSince(reporter.id, now() - 3600);
  if (filed >= HOURLY_LIMIT) fail(429, "thatsLotReportsHourTry");
  const t = (await reportTarget(r.type, r.id)) ?? missing("contentNotFound");
  // a direct message can only be reported by someone who is in that conversation
  if ((r.type === "dm" || r.type === "group") && !t.participants?.includes(reporter.id)) missing("contentNotFound");
  if (t.authorId === reporter.id) bad("cantReportOwnContent");
  // the snapshot keeps what was reported readable after the content itself is gone
  const duplicate = r.reason === "duplicate" ? await duplicateOf(r.id, r.duplicateOf) : {};
  const snapshot = JSON.stringify({
    author: t.author,
    text: t.text,
    whole: true,
    where: t.where,
    link: t.link,
    ...duplicate,
  });
  const filing = { reason: r.reason, detail: r.detail, snapshot };
  await repo.fileReport(reporter.id, r.type, r.id, filing);
}

async function duplicateOf(id: number, other = 0) {
  if (!Number.isSafeInteger(other) || other < 1 || other > 2147483647) bad("pickTheOtherArtist");
  if (other === id) bad("pickTwoDifferentItems");
  const page = (await pageOf("artist", other)) ?? missing("artistNotFound");
  return { duplicateId: other, duplicateName: page.label };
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
