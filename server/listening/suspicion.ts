import { and, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import * as Sentry from "@sentry/bun";
import { db, transactRetry, type Tx } from "../db/client";
import { albums, artists, listeningSuspicion, reports, suspicionQueue, tracks } from "../db/schema";
import { exclusive } from "../kv";
import { first, now } from "../util";
import { addedPlayRanges, listeningPairs } from "./evidence";
import type { ListeningEvidence } from "../../shared/listening-evidence";
import { logger } from "../../shared/log";

const log = logger("suspicion");

// A scrobble that starts before the one ahead of it could have been played (half the track, at most four minutes)
// is a point. Points drain away over time, so an odd glitch is forgotten, and an account that piles them up is
// flagged to the admins. Nothing is ever refused. Imports are left out: their timing is whatever the old service kept.
const DRAIN_PER_HOUR = 10;
const FLAG_AT = 60;
// Concentrated plays weigh more; this alone does not establish intent.
const TARGETED = { track: 3, album: 2, artist: 2 };
const TARGET_SHARE = 0.5;
const TARGET_MIN = 5;

type Play = { track: number; album: number | null; artist: number };
type Target = { kind: keyof typeof TARGETED; id: number };

/** The track, album or artist that most of the plays went to, if any, the narrowest first. */
function targetOf(plays: Play[]): Target | null {
  if (plays.length < TARGET_MIN) return null;
  for (const kind of ["track", "album", "artist"] as const) {
    const counts = new Map<number, number>();
    for (const p of plays) if (p[kind] !== null) counts.set(p[kind], (counts.get(p[kind]) ?? 0) + 1);
    for (const [id, n] of counts) if (n / plays.length >= TARGET_SHARE) return { kind, id };
  }
  return null;
}

async function describe({ kind, id }: Target): Promise<string> {
  if (kind === "artist") {
    const a = await first(db.select({ name: artists.name }).from(artists).where(eq(artists.id, id)));
    return `the artist ${a?.name ?? id}`;
  }
  const table = kind === "track" ? tracks : albums;
  const row = await first(
    db
      .select({ title: table.title, artist: artists.name })
      .from(table)
      .innerJoin(artists, eq(artists.id, table.artistId))
      .where(eq(table.id, id))
  );
  return row ? `the ${kind} ${row.artist} - ${row.title}` : `${kind} ${id}`;
}

async function flag(tx: Tx, userId: number, score: number, target: string | null, evidence: ListeningEvidence) {
  const detail =
    `Scrobbled faster than the music could play: ${Math.round(score)} suspicion points. ` +
    "This is a weighted, decaying score, not a play count or proof of abuse." +
    (target ? ` Flagged plays were concentrated on ${target}.` : "");
  const snapshot = JSON.stringify({ listening: evidence });
  const open = await first(
    tx
      .select({ id: reports.id })
      .from(reports)
      .where(
        and(
          isNull(reports.reporterId),
          eq(reports.reason, "listening"),
          eq(reports.targetType, "user"),
          eq(reports.targetId, userId),
          eq(reports.status, "open")
        )
      )
      .limit(1)
  );
  if (open) await tx.update(reports).set({ detail, snapshot }).where(eq(reports.id, open.id));
  else
    await tx.insert(reports).values({
      reporterId: null,
      targetType: "user",
      targetId: userId,
      reason: "listening",
      detail,
      snapshot,
      createdAt: now(),
    });
}

/** Scores the queued plays and flags the account once it has scored too much too quickly. */
async function weigh(tx: Tx, userId: number, added: { id: number; playedAt: number }[]) {
  const at = added.map((a) => a.playedAt);
  const pairs = await listeningPairs(
    userId,
    Math.min(...at),
    Math.max(...at),
    added.map((a) => a.id),
    addedPlayRanges(added)
  );
  const plays = pairs.map((p) => p.current);
  if (!plays.length) return;
  const found = targetOf(plays);
  const points = plays.length * (found ? TARGETED[found.kind] : 1);
  const description = found ? await describe(found) : null;
  const forUser = eq(listeningSuspicion.userId, userId);
  await tx.insert(listeningSuspicion).values({ userId, updatedAt: now() }).onConflictDoNothing();
  const row = tx.select().from(listeningSuspicion).where(forUser);
  const [was] = await row.for("update");
  const t = Math.max(now(), was.updatedAt);
  const drained = Math.max(0, was.score - ((t - was.updatedAt) / 3600) * DRAIN_PER_HOUR);
  let score = drained + points;
  let target = description ?? was.target;

  if (score >= FLAG_AT) {
    await flag(tx, userId, score, target, {
      from: Math.min(...pairs.map((p) => p.previous.at)),
      to: Math.max(...pairs.map((p) => p.current.at)),
      capturedAt: t,
      score,
      points,
      weight: found ? TARGETED[found.kind] : 1,
      count: pairs.length,
      pairs: pairs.slice(0, 100),
    });
    score = 0;
    target = null;
  }

  await tx.update(listeningSuspicion).set({ score, target, updatedAt: t }).where(forUser);
}

const SCORE_BATCH = 500;
const MAX_ATTEMPTS = 8;

/** Scores a listener's due plays; removing them in the scoring transaction means each one counts once. */
export async function scoreQueued(userId: number): Promise<void> {
  const due = and(eq(suspicionQueue.userId, userId), lte(suspicionQueue.nextAt, now()));
  try {
    await transactRetry(async (tx) => {
      const queued = await tx
        .select({ id: suspicionQueue.scrobbleId, playedAt: suspicionQueue.playedAt })
        .from(suspicionQueue)
        .where(due)
        .orderBy(suspicionQueue.scrobbleId)
        .limit(SCORE_BATCH)
        .for("update", { skipLocked: true });
      if (!queued.length) return;
      await weigh(tx, userId, queued);
      await tx.delete(suspicionQueue).where(
        inArray(
          suspicionQueue.scrobbleId,
          queued.map((q) => q.id)
        )
      );
    });
  } catch (e) {
    log.error("Could not score listening suspicion", { userId, error: e });
    Sentry.captureException(e);
    const attempts = sql`${suspicionQueue.attempts} + 1`;
    // The plays wait for the next attempt either way, so a failure here is only logged.
    await db
      .transaction(async (tx) => {
        await tx
          .update(suspicionQueue)
          .set({ attempts, nextAt: sql`${now()} + 60 * power(2, least(${attempts}, 10))::int` })
          .where(due);
        await tx
          .delete(suspicionQueue)
          .where(and(eq(suspicionQueue.userId, userId), gte(suspicionQueue.attempts, MAX_ATTEMPTS)));
      })
      .catch((error) => log.error("Could not delay listening suspicion", { userId, error }));
  }
}

/** Picks up plays that a crash or a failed attempt left behind. */
export async function drainSuspicion(): Promise<void> {
  const users = await db
    .selectDistinct({ userId: suspicionQueue.userId })
    .from(suspicionQueue)
    .where(lte(suspicionQueue.nextAt, now()))
    .limit(50);
  for (const { userId } of users) await scoreQueued(userId);
}

export function startSuspicion() {
  const g = globalThis as { __spinSuspicion?: ReturnType<typeof setInterval> };
  clearInterval(g.__spinSuspicion);
  g.__spinSuspicion = setInterval(() => {
    exclusive("listening-suspicion", 60_000, drainSuspicion).catch((e) => {
      log.error("Suspicion drain failed", { error: e });
      Sentry.captureException(e);
    });
  }, 30_000);
}
