import { and, asc, count, eq, like as likeOp, ne, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { db } from "../db/client";
import { auditLog } from "../db/schema";
import { first, like } from "../util";
import { auditRows, auditSubject } from "../site/repo";
import { getJson, setJson } from "../kv";
import { AUTOMATIC_ACTOR, type AuditRow } from "../../shared/admin";

// Empty strings mean "any". `action` is an exact action ("user.ban") or a group ("user").
// Automatic entries are left out unless `automatic` is set or an actor is picked.
export type AuditFilter = { actor: string; action: string; subject: string; term: string; automatic: boolean };

const contains = (column: AnyColumn, term: string) => sql`${column} LIKE ${like(term)} ESCAPE '\\'`;

function where(f: AuditFilter): SQL | undefined {
  const subject = f.subject.toLowerCase();
  let action: SQL | undefined;
  if (f.action)
    action = f.action.includes(".") ? eq(auditLog.action, f.action) : likeOp(auditLog.action, `${f.action}.%`);
  const bySubject = or(
    sql`lower(${auditSubject.username}) = ${subject}`,
    and(eq(auditLog.targetType, "user"), sql`lower(${auditLog.targetLabel}) = ${subject}`)
  );
  return and(
    f.actor ? sql`lower(${auditLog.actorName}) = ${f.actor.toLowerCase()}` : undefined,
    f.automatic || f.actor ? undefined : ne(auditLog.actorName, AUTOMATIC_ACTOR),
    action,
    f.subject ? bySubject : undefined,
    f.term ? or(contains(auditLog.targetLabel, f.term), contains(auditLog.note, f.term)) : undefined
  );
}

// Pages are raw rows and the client collapses runs within a page, so the query stays a bounded index scan.
export async function entries(
  f: AuditFilter,
  pg: { limit: number; offset: number }
): Promise<{ items: AuditRow[]; total: number }> {
  const filter = where(f);
  const [items, counted] = await Promise.all([
    auditRows(filter, pg.limit, pg.offset),
    first(
      db
        .select({ c: count() })
        .from(auditLog)
        .leftJoin(auditSubject, eq(auditSubject.id, auditLog.subjectId))
        .where(filter)
    ),
  ]);
  return { items, total: counted?.c ?? 0 };
}

const CHOICES_TTL = 5 * 60_000;
const choices = new Map<string, { at: number; value: string[] }>();

async function cachedChoices(key: string, load: () => Promise<string[]>): Promise<string[]> {
  const local = choices.get(key);
  if (local && Date.now() - local.at < CHOICES_TTL) return local.value;
  const shared = await getJson<string[]>(key);
  if (shared) {
    choices.set(key, { at: Date.now(), value: shared });
    return shared;
  }
  const value = await load();
  choices.set(key, { at: Date.now(), value });
  void setJson(key, value, CHOICES_TTL);
  return value;
}

export const actors = (): Promise<string[]> =>
  cachedChoices("admin:audit:actors", async () => {
    const rows = await db
      .selectDistinct({ n: auditLog.actorName, k: sql`lower(${auditLog.actorName})` })
      .from(auditLog)
      .orderBy(sql`2`);
    return rows.map((r) => r.n);
  });

export const actions = (): Promise<string[]> =>
  cachedChoices("admin:audit:actions", async () => {
    const rows = await db.selectDistinct({ n: auditLog.action }).from(auditLog).orderBy(asc(auditLog.action));
    return rows.map((r) => r.n);
  });
