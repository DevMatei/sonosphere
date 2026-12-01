import { and, asc, eq, gt, inArray, isNull, lt, lte, min, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import * as Sentry from "@sentry/bun";
import { db } from "../db/client";
import { relayMirrors } from "../db/schema";
import { exclusive } from "../kv";
import { now } from "../util";
import { logger } from "../../shared/log";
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
const CONCURRENT_USERS = 4;
const ROWS_PER_USER = 20;
type MirrorRow = typeof relayMirrors.$inferSelect;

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
    while (submission?.type !== "playing_now" && offset < rows.length) {
      const row = rows[offset]!;
      const next = row.submission as Submission | null;
      if (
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
