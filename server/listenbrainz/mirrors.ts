import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  min,
  notExists,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import * as Sentry from "@sentry/bun";
import { db, transact } from "../db/client";
import { relayMirrors, users } from "../db/schema";
import { HttpError } from "../http";
import { exclusive } from "../kv";
import { now } from "../util";
import { logger } from "../../shared/log";
import type { QuarantinedMirrors, RelayDelivery } from "../../shared/relay";
import { auditTx } from "../site/audit";
import { submittedListens } from "./openapi";
import { submissionStore } from "./store";
import type { RelayMirrorStore, Submission } from "./submissions";
import { writeSubmission } from "./submissions";

const log = logger("listenbrainz-mirrors");

export const relayMirrorStore: RelayMirrorStore = {
  async queue(userId, submission) {
    const [row] = await db
      .insert(relayMirrors)
      .values({ userId, submission, createdAt: now(), nextAt: now() })
      .returning({ id: relayMirrors.id });
    return row!.id;
  },
  async accept(id) {
    await db.update(relayMirrors).set({ ready: true, nextAt: now() }).where(eq(relayMirrors.id, id));
  },
  async drop(id) {
    await db.delete(relayMirrors).where(eq(relayMirrors.id, id));
  },
};

const MAX_ATTEMPTS_DELAY = 5 * 60;
const MAX_ATTEMPTS = 8;
const MAX_TOTAL_ATTEMPTS = MAX_ATTEMPTS + 3;
const CONCURRENT_USERS = 4;
const ROWS_PER_USER = 20;
type MirrorRow = typeof relayMirrors.$inferSelect;

const quarantined = and(eq(relayMirrors.ready, true), isNotNull(relayMirrors.failedAt));
const submissionType = sql<string | null>`${relayMirrors.submission}->>'type'`;
const listens = sql`${relayMirrors.submission}->'listens'`;
const listenCount = sql<
  number | null
>`CASE WHEN jsonb_typeof(${listens}) = 'array' THEN jsonb_array_length(${listens}) END`;
const retryable = and(
  sql`${submissionType} IN ('single', 'import')`,
  gt(listenCount, 0),
  lte(listenCount, submittedListens.maxItems),
  gte(relayMirrors.attempts, MAX_ATTEMPTS),
  lt(relayMirrors.attempts, MAX_TOTAL_ATTEMPTS)
);

export async function relayDelivery(userId: number): Promise<RelayDelivery> {
  const [status] = await db
    .select({
      queued: sql<number>`count(*) FILTER (WHERE ${relayMirrors.failedAt} IS NULL AND ${relayMirrors.attempts} = 0)::int`,
      retrying: sql<number>`count(*) FILTER (WHERE ${relayMirrors.failedAt} IS NULL AND ${relayMirrors.attempts} > 0)::int`,
      quarantined: sql<number>`count(*) FILTER (WHERE ${relayMirrors.failedAt} IS NOT NULL)::int`,
    })
    .from(relayMirrors)
    .where(and(eq(relayMirrors.userId, userId), eq(relayMirrors.ready, true)));
  return status!;
}

export async function quarantinedMirrors(limit: number, offset: number): Promise<QuarantinedMirrors> {
  const [items, [total]] = await Promise.all([
    db
      .select({
        id: relayMirrors.id,
        username: users.username,
        createdAt: relayMirrors.createdAt,
        failedAt: sql<number>`${relayMirrors.failedAt}`,
        attempts: relayMirrors.attempts,
        listenCount,
        playingNow: sql<boolean>`coalesce(${submissionType} = 'playing_now', false)`,
        canRetry: sql<boolean>`coalesce(${retryable}, false)`,
      })
      .from(relayMirrors)
      .innerJoin(users, eq(users.id, relayMirrors.userId))
      .where(quarantined)
      .orderBy(desc(relayMirrors.failedAt), desc(relayMirrors.id))
      .limit(limit)
      .offset(offset),
    db.select({ count: count() }).from(relayMirrors).where(quarantined),
  ]);
  return { items, total: total!.count, limit };
}

export function retryRelayMirror(id: number, attempts: number, actor: { id: number; username: string }) {
  return transact(async (tx) => {
    const [row] = await tx
      .update(relayMirrors)
      .set({ failedAt: null, nextAt: now() })
      .where(and(eq(relayMirrors.id, id), eq(relayMirrors.attempts, attempts), quarantined, retryable))
      .returning({ userId: relayMirrors.userId });
    if (!row) return false;
    await auditTx(tx, actor, {
      action: "relay.mirror.retry",
      targetType: "relay-mirror",
      targetId: id,
      subjectId: row.userId,
      data: { attempts },
    });
    return true;
  });
}

async function writeMirrorBatch(userId: number, rows: MirrorRow[]): Promise<void> {
  const ids = rows.map((row) => row.id);
  try {
    const submissions = rows.map(({ submission }) => {
      const saved = submission as Submission | null;
      if (!saved || !Array.isArray(saved.listens)) throw new Error("Invalid queued relay submission");
      return saved;
    });
    const type = submissions[0]!.type;
    const submission = { type, listens: submissions.flatMap((saved) => saved.listens) };
    await writeSubmission(userId, submission, "relay", submissionStore);
    if (type === "playing_now") {
      await db
        .delete(relayMirrors)
        .where(
          and(
            eq(relayMirrors.userId, userId),
            eq(relayMirrors.ready, true),
            isNull(relayMirrors.failedAt),
            lte(relayMirrors.id, ids[0]!),
            sql`${relayMirrors.submission}->>'type' = 'playing_now'`
          )
        );
    } else {
      await db.delete(relayMirrors).where(inArray(relayMirrors.id, ids));
    }
  } catch (e) {
    if (e instanceof HttpError && e.status === 429) {
      await db
        .update(relayMirrors)
        .set({ nextAt: now() + (e.retryAfter ?? 60) })
        .where(inArray(relayMirrors.id, ids));
      return;
    }
    const attempts = Math.max(...rows.map((row) => row.attempts)) + 1;
    if (rows.length > 1 && attempts >= 2) {
      const middle = Math.floor(rows.length / 2);
      await writeMirrorBatch(userId, rows.slice(0, middle));
      await writeMirrorBatch(userId, rows.slice(middle));
      return;
    }
    const wait = Math.min(MAX_ATTEMPTS_DELAY, 15 * 2 ** Math.min(attempts, 5));
    const failedAt = attempts >= MAX_ATTEMPTS ? now() : null;
    log.error("Could not write relay mirror batch", {
      userId,
      ids,
      attempts,
      retryIn: failedAt ? null : wait,
      error: e,
    });
    Sentry.captureException(e);
    await db
      .update(relayMirrors)
      .set({ attempts, failedAt, nextAt: now() + wait })
      .where(inArray(relayMirrors.id, ids));
  }
}

async function drainUserMirrors(userId: number, rows: MirrorRow[]): Promise<void> {
  rows.sort((a, b) => a.id - b.id);
  for (let offset = 0; offset < rows.length; ) {
    const first = rows[offset++]!;
    const submission = first.submission as Submission | null;
    const batch = [first];
    let length = Array.isArray(submission?.listens) ? submission.listens.length : Infinity;
    // Staff retries get one isolated local write and must not raise other rows' attempt counts.
    while (first.attempts < MAX_ATTEMPTS && submission?.type !== "playing_now" && offset < rows.length) {
      const row = rows[offset]!;
      const next = row.submission as Submission | null;
      if (
        row.attempts >= MAX_ATTEMPTS ||
        next?.type === "playing_now" ||
        !Array.isArray(next?.listens) ||
        length + next.listens.length > submittedListens.maxItems
      )
        break;
      batch.push(row);
      length += next.listens.length;
      offset++;
    }
    await writeMirrorBatch(userId, batch);
  }
}

/** Writes accepted relay submissions locally, off the request path, and retries failures with backoff. */
export async function drainRelayMirrors(): Promise<void> {
  const at = now();
  await db.delete(relayMirrors).where(and(eq(relayMirrors.ready, false), lt(relayMirrors.createdAt, at - 86_400)));
  const ready = and(eq(relayMirrors.ready, true), isNull(relayMirrors.failedAt), lte(relayMirrors.nextAt, at));
  const retry = alias(relayMirrors, "retry");
  const coolingDown = db
    .select({ id: retry.id })
    .from(retry)
    .where(
      and(eq(retry.userId, relayMirrors.userId), eq(retry.ready, true), isNull(retry.failedAt), gt(retry.nextAt, at))
    );
  const users = db.$with("due_relay_users").as(
    db
      .select({ userId: relayMirrors.userId })
      .from(relayMirrors)
      .where(and(ready, notExists(coolingDown)))
      .groupBy(relayMirrors.userId)
      .orderBy(asc(min(relayMirrors.nextAt)), asc(min(relayMirrors.id)), asc(relayMirrors.userId))
      .limit(CONCURRENT_USERS)
  );
  const batch = db
    .select()
    .from(relayMirrors)
    .where(and(ready, eq(relayMirrors.userId, users.userId)))
    .orderBy(asc(relayMirrors.nextAt), asc(relayMirrors.id))
    .limit(ROWS_PER_USER)
    .as("relay_user_batch");
  const due = await db
    .with(users)
    .select()
    .from(users)
    .innerJoinLateral(batch, sql`true`)
    .orderBy(asc(batch.nextAt), asc(batch.id));
  const grouped = Map.groupBy(
    due.map(({ relay_user_batch }) => relay_user_batch),
    (row) => row.userId
  );
  const results = await Promise.allSettled([...grouped].map(([userId, rows]) => drainUserMirrors(userId, rows)));
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
  }
}

export const runRelayDrain = () => exclusive("relay-mirrors", 60_000, drainRelayMirrors);

export function startRelayDrain() {
  const g = globalThis as { __spinRelayDrain?: ReturnType<typeof setInterval> };
  clearInterval(g.__spinRelayDrain);
  const tick = () => {
    runRelayDrain().catch((e) => {
      log.error("Relay mirror drain failed", { error: e });
      Sentry.captureException(e);
    });
  };
  g.__spinRelayDrain = setInterval(tick, 30_000);
  tick();
}
