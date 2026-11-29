import { and, asc, eq, lt, lte } from "drizzle-orm";
import * as Sentry from "@sentry/bun";
import { db } from "../db/client";
import { relayMirrors } from "../db/schema";
import { exclusive } from "../kv";
import { now } from "../util";
import { submissionStore } from "./store";
import type { RelayMirrorStore, Submission } from "./submissions";
import { writeSubmission } from "./submissions";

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

/** Writes accepted relay submissions locally, off the request path, and retries failures with backoff. */
export async function drainRelayMirrors(): Promise<void> {
  await db.delete(relayMirrors).where(and(eq(relayMirrors.ready, false), lt(relayMirrors.createdAt, now() - 86_400)));
  const due = await db
    .select()
    .from(relayMirrors)
    .where(and(eq(relayMirrors.ready, true), lte(relayMirrors.nextAt, now())))
    .orderBy(asc(relayMirrors.id))
    .limit(20);
  for (const row of due) {
    try {
      await writeSubmission(row.userId, row.submission as Submission, "relay", submissionStore);
      await db.delete(relayMirrors).where(eq(relayMirrors.id, row.id));
    } catch (e) {
      const attempts = row.attempts + 1;
      const wait = Math.min(MAX_ATTEMPTS_DELAY, 15 * 2 ** Math.min(attempts, 5));
      await db
        .update(relayMirrors)
        .set({ attempts, nextAt: now() + wait })
        .where(eq(relayMirrors.id, row.id));
      console.error("relay mirror:", e);
      Sentry.captureException(e);
    }
  }
}

export const runRelayDrain = () => exclusive("relay-mirrors", 60_000, drainRelayMirrors);

export function startRelayDrain() {
  const g = globalThis as { __spinRelayDrain?: ReturnType<typeof setInterval> };
  clearInterval(g.__spinRelayDrain);
  const tick = () => {
    runRelayDrain().catch((e) => {
      console.error("relay mirror drain:", e);
      Sentry.captureException(e);
    });
  };
  g.__spinRelayDrain = setInterval(tick, 30_000);
  tick();
}
