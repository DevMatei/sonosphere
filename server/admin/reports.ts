import { bad, missing, oneOf, Router, type Viewer } from "../http";
import { adminOnly, staff } from "../guards";
import { configAdminIds, isAdmin } from "../site/roles";
import { idList, note, paging } from "./common";
import { pagesOf, reportTargetKey, reportTargets, snapshotOf } from "../moderation/repo";
import * as repo from "./reports.repo";
import type { ReportResolved, ReportsClosed, ReportTimeline, StaffReport, StaffReportList } from "../../shared/admin";
import { allows } from "../../shared/access";
import type { ListeningEvidence, ListeningInvestigation } from "../../shared/listening-evidence";
import { listeningPairs } from "../listening/evidence";
import { parseObject } from "../site/repo";

export const router = new Router({ jsonOnly: true });

const STATUSES = ["open", "closed", "all"] as const;
const REASONS = ["spam", "abuse", "inappropriate", "impersonation", "other", "duplicate", "listening"] as const;
const TYPES = [
  "shout",
  "wiki",
  "journal",
  "event",
  "playlist",
  "obsession",
  "image",
  "artist",
  "user",
  "dm",
  "group",
] as const;
const DECISIONS = ["dismiss", "remove", "suspend", "mute", "merge"] as const;

router.get<StaffReportList>("/api/admin/reports", async (c) => {
  const me = staff(c, "reports.read");
  const status = oneOf(c.q.get("status"), STATUSES) ?? "open";
  const pg = paging(c.q);
  const filter = { status, type: oneOf(c.q.get("type"), TYPES), reason: oneOf(c.q.get("reason"), REASONS) };
  const { rows, total } = await repo.listReports(filter, pg.limit, pg.offset);
  const dmIds = rows.flatMap((r) => (r.targetType === "dm" ? [r.targetId] : []));
  const groupIds = rows.flatMap((r) => (r.targetType === "group" ? [r.targetId] : []));
  const duplicates = rows.flatMap((r) => {
    const id = snapshotOf(r.snapshot).duplicateId;
    return id ? [{ type: "artist", id }] : [];
  });
  const [{ live: liveTargets, authors }, removedDm, removedGroup, otherCounts, duplicatePages] = await Promise.all([
    reportTargets(rows),
    repo.removedMessages(dmIds),
    repo.removedGroupMessages(groupIds),
    repo.otherOpenCounts(rows),
    pagesOf(duplicates),
  ]);
  const { targetRoles } = await import("../access/service");
  const roles = await targetRoles([...authors.keys()]);
  const items = rows.map((r): StaffReport => {
    const live = liveTargets.get(reportTargetKey(r));
    const snap = snapshotOf(r.snapshot);
    const author = live?.authorId ? (authors.get(live.authorId) ?? null) : null;
    const isDm = r.targetType === "dm" || r.targetType === "group";
    // transcript links are for admins only (the server checks too)
    let link = live?.link ?? null;
    if (isDm) {
      const canRead = me.access
        ? me.access.owner || me.access.permissions.includes("messages.transcripts")
        : isAdmin(me);
      link = live && canRead ? live.link : null;
    }
    const others = otherCounts.get(`${r.targetType}:${r.targetId}`) ?? 0;
    const dmExtra = isDm
      ? {
          threadId: live?.threadId ?? null,
          authorMuted: !!author?.dmMuted,
          removed: r.targetType === "dm" ? removedDm.has(r.targetId) : removedGroup.has(r.targetId),
        }
      : {};
    const duplicateId = snap.duplicateId;
    const duplicatePage = duplicateId ? duplicatePages.get(`artist:${duplicateId}`) : undefined;
    const duplicate = duplicateId
      ? { name: duplicatePage?.label ?? snap.duplicateName ?? "", link: duplicatePage?.link ?? null }
      : undefined;
    return {
      id: r.id,
      type: r.targetType,
      targetId: r.targetId,
      reason: r.reason,
      detail: r.detail,
      status: r.status,
      outcome: r.outcome,
      note: r.resolutionNote,
      reporter: r.reporter,
      resolver: r.resolver,
      createdAt: r.createdAt,
      resolvedAt: r.resolvedAt,
      exists: !!live,
      author: author?.username ?? snap.author ?? null,
      authorSuspended: !!author?.suspended,
      authorBanned: !!author?.banned,
      authorStaff: !!author && (roles.get(author.id) ?? "user") !== "user",
      // what was reported, not what the author may have changed it to since
      text: snap.text ?? live?.text ?? "",
      editedSince:
        !!live && snap.text !== undefined && (snap.whole ? live.text : live.text.slice(0, 2000)) !== snap.text,
      where: live?.where ?? snap.where ?? "",
      link,
      others: r.status === "open" ? Math.max(0, others - 1) : others,
      ...dmExtra,
      ...(duplicate && { duplicate }),
    };
  });
  return {
    items,
    total,
    ...pg,
    open: await repo.openCount(),
    byType: await repo.facet(status, "type"),
    byReason: await repo.facet(status, "reason"),
  };
});

router.get<ReportTimeline>("/api/admin/reports/:id/timeline", async (c) => {
  const me = staff(c, "reports.read");
  const id = Number(c.params[0]);
  if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647) missing("reportNotFound");
  const events = (await repo.reportTimeline(id, !me.access || allows(me, "audit.read"))) ?? missing("reportNotFound");
  return { events };
});

router.get<ListeningInvestigation>("/api/admin/reports/:id/listening", async (c) => {
  staff(c, "reports.read");
  const r = (await repo.findReport(Number(c.params[0]))) ?? missing("reportNotFound");
  if (r.reason !== "listening" || r.targetType !== "user") bad("unknownAction");
  const captured = (parseObject(r.snapshot).listening as ListeningEvidence | undefined) ?? null;
  const to = c.q.has("to") ? Number(c.q.get("to")) : (captured?.to ?? r.createdAt);
  const defaultFrom = Math.max(captured?.from ?? r.createdAt - 86400, to - 7 * 86400);
  const from = c.q.has("from") ? Number(c.q.get("from")) : defaultFrom;
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from || to - from > 7 * 86400) {
    bad("invalidRange", { range: `${from}:${to}` });
  }
  return { captured, from, to, pairs: await listeningPairs(r.targetId, from, to) };
});

router.post<ReportsClosed>("/api/admin/reports/bulk", async (c) => {
  const me = staff(c, "reports.manage");
  const ids = idList(c.body.ids, 200);
  if (!ids.length) bad("pickLeastOneReport");
  return { closed: await repo.dismissAll(me, ids, note(c)) };
});

router.post<ReportResolved>("/api/admin/reports/:id", async (c) => {
  const me = staff(c, "reports.manage");
  const r = (await repo.findReport(Number(c.params[0]))) ?? missing("reportNotFound");
  const action = oneOf(String(c.body.action), DECISIONS) ?? bad("unknownAction");
  if (r.status !== "open") bad("reportAlreadyResolved");
  if (action === "merge") {
    const closed = await mergeDuplicate(adminOnly(c, "catalogue.manage"), r, c.body.keep === "reported", note(c));
    return { ok: true, closed };
  }
  return { ok: true, closed: await repo.resolve(me, r, action, note(c), await configAdminIds()) };
});

type Report = NonNullable<Awaited<ReturnType<typeof repo.findReport>>>;

async function mergeDuplicate(me: Viewer, r: Report, keepReported: boolean, why: string) {
  const other = snapshotOf(r.snapshot).duplicateId;
  if (r.reason !== "duplicate" || r.targetType !== "artist" || !other) return bad("unknownAction");
  const [source, target] = keepReported ? [other, r.targetId] : [r.targetId, other];
  const { mergeItems } = await import("./catalogue");
  await mergeItems(me, "artist", source, target, why || `From report #${r.id}`);
  return repo.closeMerged(me.id, [r.targetId, other], why);
}
