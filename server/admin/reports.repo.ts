import { and, count, desc, eq, gte, inArray, isNotNull, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, transact, transactRetry, type Tx } from "../db/client";
import { auditLog, dmGroupMessages, dmMessages, reports, users } from "../db/schema";
import { notifyWatched } from "../discord/repo";
import { bad, fail } from "../http";
import { first, now } from "../util";
import type { User } from "../users/repo";
import { getJson, setJson } from "../kv";
import { checkCanAct } from "./common";
import { allows } from "../../shared/access";
import type { ReportTimelineEvent } from "../../shared/admin";
import {
  closeReportsTx,
  removeContentTx,
  reportTargetKey as targetKey,
  reportTargets,
  reportTargetTx,
  snapshotOf,
} from "../moderation/repo";
import { type AuditEntry, auditManyTx, auditTx } from "../site/audit";
import { announceRemoved } from "../dm/service";
import type { Removed } from "../dm/repo";
import type { GroupRemoved } from "../dm/groups.repo";

type ReportRow = typeof reports.$inferSelect;
type ReportStatus = "open" | "closed" | "all";
type ReportFilter = { status: ReportStatus; type: string | null; reason: string | null };

const inStatus = (status: ReportStatus): SQL | undefined => (status === "all" ? undefined : eq(reports.status, status));

// Closed reports are ordered by when they were resolved, the rest by when they were filed.
export async function listReports(
  f: ReportFilter,
  limit: number,
  offset: number
): Promise<{ rows: (ReportRow & { reporter: string | null; resolver: string | null })[]; total: number }> {
  const reporter = alias(users, "reporter");
  const resolver = alias(users, "resolver");
  const where = and(
    inStatus(f.status),
    f.type ? eq(reports.targetType, f.type) : undefined,
    f.reason ? eq(reports.reason, f.reason) : undefined
  );
  const [rows, total] = await Promise.all([
    db
      .select({ report: reports, reporter: reporter.username, resolver: resolver.username })
      .from(reports)
      .leftJoin(reporter, eq(reporter.id, reports.reporterId))
      .leftJoin(resolver, eq(resolver.id, reports.resolvedBy))
      .where(where)
      .orderBy(desc(f.status === "closed" ? reports.resolvedAt : reports.createdAt), desc(reports.id))
      .limit(limit)
      .offset(offset),
    db.$count(reports, where),
  ]);
  return {
    rows: rows.map((r) => ({ ...r.report, reporter: r.reporter, resolver: r.resolver })),
    total,
  };
}

const FACET_TTL = 60_000;
const facetCache = new Map<string, { at: number; value: Record<string, number> }>();

export async function facet(status: ReportStatus, by: "type" | "reason"): Promise<Record<string, number>> {
  const key = `admin:reports:facet:${status}:${by}`;
  const local = facetCache.get(key);
  if (local && Date.now() - local.at < FACET_TTL) return local.value;
  const shared = await getJson<Record<string, number>>(key);
  if (shared) {
    facetCache.set(key, { at: Date.now(), value: shared });
    return shared;
  }
  const column = by === "type" ? reports.targetType : reports.reason;
  const rows = await db.select({ k: column, c: count() }).from(reports).where(inStatus(status)).groupBy(column);
  const value = Object.fromEntries(rows.map((r) => [r.k, r.c]));
  facetCache.set(key, { at: Date.now(), value });
  void setJson(key, value, FACET_TTL);
  return value;
}

export const openCount = (): Promise<number> => db.$count(reports, eq(reports.status, "open"));

export async function otherOpenCounts(rows: { targetType: string; targetId: number }[]): Promise<Map<string, number>> {
  if (!rows.length) return new Map();
  const pairs = rows.map((r) => and(eq(reports.targetType, r.targetType), eq(reports.targetId, r.targetId)));
  const counts = await db
    .select({ targetType: reports.targetType, targetId: reports.targetId, n: count() })
    .from(reports)
    .where(and(eq(reports.status, "open"), or(...pairs)))
    .groupBy(reports.targetType, reports.targetId);
  return new Map(counts.map((r) => [`${r.targetType}:${r.targetId}`, Number(r.n)]));
}

// A removed direct message still exists for staff.
export async function removedMessages(ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const rows = await db
    .select({ id: dmMessages.id })
    .from(dmMessages)
    .where(and(inArray(dmMessages.id, ids), isNotNull(dmMessages.deletedAt)));
  return new Set(rows.map((r) => r.id));
}

export async function removedGroupMessages(ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const rows = await db
    .select({ id: dmGroupMessages.id })
    .from(dmGroupMessages)
    .where(and(inArray(dmGroupMessages.id, ids), isNotNull(dmGroupMessages.deletedAt)));
  return new Set(rows.map((r) => r.id));
}

export const findReport = (id: number): Promise<ReportRow | null> =>
  first(db.select().from(reports).where(eq(reports.id, id)).limit(1));

const REPORT_AUDIT_ACTIONS = [
  "report.dismiss",
  "report.remove",
  "report.suspend",
  "report.mute",
  "shout.delete",
  "journal.delete",
  "wiki.delete",
  "dm.delete",
  "user.suspend",
  "user.unsuspend",
  "user.ban",
  "user.unban",
  "user.probation",
  "user.release",
];

export async function reportTimeline(id: number, includeAudit: boolean): Promise<ReportTimelineEvent[] | null> {
  const reporter = alias(users, "reporter");
  const resolver = alias(users, "resolver");
  const rows = await db
    .select({
      createdAt: reports.createdAt,
      reporter: reporter.username,
      reason: reports.reason,
      detail: reports.detail,
      resolvedAt: reports.resolvedAt,
      resolver: resolver.username,
      outcome: reports.outcome,
      resolutionNote: reports.resolutionNote,
      audit: {
        id: auditLog.id,
        at: auditLog.createdAt,
        action: auditLog.action,
        actor: auditLog.actorName,
        note: auditLog.note,
      },
    })
    .from(reports)
    .leftJoin(reporter, eq(reporter.id, reports.reporterId))
    .leftJoin(resolver, eq(resolver.id, reports.resolvedBy))
    .leftJoin(
      auditLog,
      includeAudit
        ? and(
            eq(auditLog.targetType, reports.targetType),
            eq(auditLog.targetId, reports.targetId),
            inArray(auditLog.action, REPORT_AUDIT_ACTIONS),
            gte(auditLog.createdAt, reports.createdAt),
            or(isNull(reports.resolvedAt), lte(auditLog.createdAt, reports.resolvedAt))
          )
        : sql`false`
    )
    .where(eq(reports.id, id))
    .orderBy(auditLog.createdAt, auditLog.id);
  const r = rows[0];
  if (!r) return null;

  const events: ReportTimelineEvent[] = [
    { kind: "opened", at: r.createdAt, actor: r.reporter, reason: r.reason, note: r.detail },
  ];
  for (const { audit } of rows) {
    if (audit) events.push({ ...audit, kind: "audit" });
  }
  if (r.resolvedAt !== null) {
    events.push({ kind: "closed", at: r.resolvedAt, actor: r.resolver, outcome: r.outcome, note: r.resolutionNote });
  }
  return events;
}

type Decision = "dismiss" | "remove" | "suspend" | "mute";
const OUTCOME: Record<Decision, string> = {
  dismiss: "dismissed",
  remove: "content removed",
  suspend: "author suspended",
  mute: "author muted",
};

// Closes every open report about the same thing and returns how many, or null if another moderator got there
// first. A removed direct message is pushed onto `removed` so both people's open tabs can be told once the
// transaction commits.
async function decideTx(
  tx: Tx,
  me: User,
  r: ReportRow,
  action: Decision,
  why: string,
  configured: number[],
  removed: (Removed | GroupRemoved)[]
): Promise<number | null> {
  if (me.access && action !== "dismiss") {
    const permission =
      action === "suspend" ? "users.suspend" : action === "mute" ? "messages.moderate" : "content.manage";
    if (!allows(me, permission)) return fail(403, "permissionDenied");
    if (action !== "remove" && !allows(me, "content.manage")) return fail(403, "permissionDenied");
  }
  // a competing decision on the same target waits here, then finds its report closed
  const open = await tx
    .select({ id: reports.id })
    .from(reports)
    .where(and(eq(reports.targetType, r.targetType), eq(reports.targetId, r.targetId), eq(reports.status, "open")))
    .orderBy(reports.id)
    .for("update");
  if (!open.some((o) => o.id === r.id)) return null;
  const t = await reportTargetTx(tx, r.targetType, r.targetId);
  if (r.targetType === "artist" && action !== "dismiss") bad("unknownAction");
  // nothing is left to act on, and the outcome must not claim otherwise
  if (!t && action !== "dismiss") bad("reportedContentGoneDismiss");
  let author: User | null = null;
  if (t?.authorId) {
    const [row] = await tx.select().from(users).where(eq(users.id, t.authorId));
    author = row ?? null;
    if (author && me.access) {
      const { accessFor } = await import("../access/service");
      author = { ...author, access: await accessFor(author.id, tx) };
    }
  }
  if (action !== "dismiss" && t) {
    if (action === "suspend") {
      if (!author) return bad("authorsAccountNoLongerExists");
      checkCanAct(me, author, "suspend", configured);
      await tx.update(users).set({ suspended: true }).where(eq(users.id, author.id));
      await notifyWatched(tx, author.id);
      await auditTx(tx, me, {
        action: "user.suspend",
        targetType: "user",
        targetId: author.id,
        label: author.username,
        subjectId: author.id,
        note: why || `From report #${r.id}`,
      });
    }
    if (action === "mute") {
      if (r.targetType !== "dm" && r.targetType !== "group") bad("mutingOnlyReportedMessages");
      if (!author) return bad("authorsAccountNoLongerExists");
      checkCanAct(me, author, "mute", configured);
      await tx.update(users).set({ dmMuted: true }).where(eq(users.id, author.id));
      await auditTx(tx, me, {
        action: "dm.mute",
        targetType: "user",
        targetId: author.id,
        label: author.username,
        subjectId: author.id,
        note: why || `From report #${r.id}`,
      });
    }
    if (r.targetType === "user" && action === "remove") bad("profileCantBeRemoved");
    const gone = await removeContentTx(tx, r.targetType, r.targetId, me.id);
    if (gone) removed.push(gone);
  }
  const closed = await closeReportsTx(tx, r.targetType, r.targetId, OUTCOME[action], me.id, why);
  await auditTx(tx, me, reportAudit(r, action, why, closed, t, author?.id ?? null));
  return closed;
}

function reportAudit(
  r: ReportRow,
  action: Decision,
  why: string,
  closed: number,
  t: Awaited<ReturnType<typeof reportTargetTx>>,
  subjectId: number | null
): AuditEntry {
  const where = t?.where ?? snapshotOf(r.snapshot).where ?? "";
  return {
    action: `report.${action}`,
    targetType: r.targetType,
    targetId: r.targetId,
    label: t?.author ? `${where} by ${t.author}` : where,
    subjectId,
    note: why,
    data: { report: r.id, closed, reason: r.reason },
  };
}

export const closeMerged = (by: number, artistIds: number[], why: string): Promise<number> =>
  transact(async (tx) => {
    let closed = 0;
    for (const id of artistIds) closed += await closeReportsTx(tx, "artist", id, "artists merged", by, why);
    return closed;
  });

export async function resolve(
  me: User,
  r: ReportRow,
  action: Decision,
  why: string,
  configured: number[]
): Promise<number> {
  const removed: (Removed | GroupRemoved)[] = [];
  const closed =
    (await transact((tx) => decideTx(tx, me, r, action, why, configured, removed))) ?? bad("reportAlreadyResolved");
  await announceRemoved(removed);
  return closed;
}

type Target = Pick<ReportRow, "targetType" | "targetId">;
const openTargets = (targets: Iterable<Target>) => {
  const matches = Array.from(targets, (r) =>
    and(eq(reports.targetType, r.targetType), eq(reports.targetId, r.targetId))
  );
  return and(eq(reports.status, "open"), or(...matches));
};

export async function dismissAll(me: User, ids: number[], why: string): Promise<number> {
  if (!ids.length) return 0;
  return transactRetry(async (tx) => {
    const selected = await tx
      .select()
      .from(reports)
      .where(and(inArray(reports.id, ids), eq(reports.status, "open")));
    if (!selected.length) return 0;

    const candidates = new Map(selected.map((r) => [targetKey(r), r]));
    const locked = await tx
      .select({ id: reports.id })
      .from(reports)
      .where(openTargets(candidates.values()))
      .orderBy(reports.id)
      .for("update");
    const openIds = new Set(locked.map((r) => r.id));
    const byId = new Map(selected.map((r) => [r.id, r]));
    const targets = new Map<string, ReportRow>();
    for (const id of ids) {
      const r = byId.get(id);
      if (!r || !openIds.has(id)) continue;
      const key = targetKey(r);
      if (!targets.has(key)) targets.set(key, r);
    }
    if (!targets.size) return 0;

    const { live, authors } = await reportTargets(targets.values(), tx);

    const closed = await tx
      .update(reports)
      .set({ status: "closed", outcome: OUTCOME.dismiss, resolvedBy: me.id, resolvedAt: now(), resolutionNote: why })
      .where(openTargets(targets.values()))
      .returning({ targetType: reports.targetType, targetId: reports.targetId });
    const counts = new Map<string, number>();
    for (const r of closed) {
      const key = targetKey(r);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }

    await auditManyTx(
      tx,
      me,
      [...targets].map(([key, r]) => {
        const target = live.get(key) ?? null;
        const authorId = target?.authorId ?? null;
        const subjectId = authorId && authors.has(authorId) ? authorId : null;
        return reportAudit(r, "dismiss", why, counts.get(key) ?? 0, target, subjectId);
      })
    );
    return closed.length;
  });
}
