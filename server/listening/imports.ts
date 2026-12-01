import { and, asc, count, desc, eq, inArray, isNull, lt, ne, notInArray, or, sql } from "drizzle-orm";
import { db, importDb, importTransact, importTransactRetry, transact, type Conn, type Tx } from "../db/client";
import { importChunks, importFeedback, importJobs, importReceipts, lovedTracks, recordingMbids } from "../db/schema";
import { need } from "../guards";
import { bad, fail, int, missing, Router, throttle } from "../http";
import { attempt, type Lease, LeaseLost } from "../kv";
import { type Fence, fencedExclusive } from "../leases";
import { advanceLatestImport } from "../listenbrainz/repo";
import { lastfmCall } from "../metadata/sources";
import { clean, now, UUID } from "../util";
import { listeningChanged } from "../realtime";
import * as Sentry from "@sentry/bun";
import { importListenBrainz, importLoveTime, importLoved, scrobbleMany } from "./service";
import {
  importReceiptRoutes,
  REJECTED_LIMIT,
  saveImportReceipt,
  saveOutcomes,
  scrobbleOutcome,
  type ImportOutcome,
} from "./import-receipts";
import {
  IMPORT_CHUNK,
  IMPORT_MAX,
  type ImportJob,
  type ImportKind,
  type ImportRow,
  type ImportState,
} from "../../shared/imports";
import { logger } from "../../shared/log";

const log = logger("imports");

const ACTIVE = ["uploading", "queued", "running"];
const CHUNK_BODY_LIMIT = 8 * 1024 * 1024;
const ROUND_MS = 10_000;
const SLICE_MS = 2_000;
const FILE_CONCURRENCY = 2;
const IMPORT_SLICE = 250;
const LASTFM_BATCH_PAGES = 5;
const LASTFM_WINDOW = 4;
const LASTFM_RATE = 4;
const LASTFM_BATCH_MS = 5000;

type Row = ImportRow;
type Job = typeof importJobs.$inferSelect;

const statusColumns = {
  id: importJobs.id,
  kind: importJobs.kind,
  status: importJobs.status,
  lastfmUser: importJobs.lastfmUser,
  phase: importJobs.phase,
  total: importJobs.total,
  done: importJobs.done,
  accepted: importJobs.accepted,
  error: importJobs.error,
  createdAt: importJobs.createdAt,
  updatedAt: importJobs.updatedAt,
};

const stepColumns = {
  id: importJobs.id,
  userId: importJobs.userId,
  kind: importJobs.kind,
  lastfmUser: importJobs.lastfmUser,
  phase: importJobs.phase,
  lastfmTo: importJobs.lastfmTo,
  thenLoved: importJobs.thenLoved,
  pages: importJobs.pages,
  cursor: importJobs.cursor,
  total: importJobs.total,
  done: importJobs.done,
  accepted: importJobs.accepted,
  failures: importJobs.failures,
};
type StepJob = Pick<Job, keyof typeof stepColumns> & { fence: Fence };

const shown = (j: Pick<Job, keyof typeof statusColumns>): ImportJob => ({
  id: j.id,
  kind: j.kind as ImportKind,
  status: j.status as ImportJob["status"],
  lastfmUser: j.lastfmUser,
  phase: j.phase as ImportJob["phase"],
  total: j.total,
  done: j.done,
  accepted: j.accepted,
  error: j.error,
  createdAt: j.createdAt,
  updatedAt: j.updatedAt,
});

async function latest(userId: number, conn: Conn = db) {
  const rows = await conn
    .select(statusColumns)
    .from(importJobs)
    .where(eq(importJobs.userId, userId))
    .orderBy(desc(importJobs.createdAt), desc(importJobs.id))
    .limit(1);
  return rows[0];
}

async function ownJob(userId: number, raw: string | undefined) {
  const id = int(raw);
  if (id === null) return missing("importNotFound");
  const [j] = await db
    .select({ ...statusColumns, userId: importJobs.userId })
    .from(importJobs)
    .where(and(eq(importJobs.id, id), eq(importJobs.userId, userId)));
  return j ?? missing("importNotFound");
}

async function startJob(
  userId: number,
  values: Pick<Job, "kind" | "status" | "total"> & Partial<Job>,
  source: "spotify" | null
) {
  await throttle(`import:${userId}`, 10, 86_400, "tooManyImportsToday");
  return transact(async (tx) => {
    // two uploads at once must not both see no import running
    await tx.execute(sql`SELECT pg_advisory_xact_lock(727002, ${userId})`);
    const busy = await latest(userId, tx);
    if (busy && ACTIVE.includes(busy.status)) fail(409, "alreadyImportGoingWaitFinish");
    const t = now();
    const [job] = await tx
      .insert(importJobs)
      .values({ userId, ...values, createdAt: t, updatedAt: t })
      .returning(statusColumns);
    await tx.insert(importReceipts).values({ jobId: job!.id, source });
    return job!;
  });
}

function readRow(v: unknown): Row | null {
  const r = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
  const raw = String(r.recordingMbid ?? "").toLowerCase();
  const recordingMbid = UUID.test(raw) ? raw : undefined;
  const value = r.timestamp;
  const ts = typeof value === "number" || typeof value === "string" ? Math.floor(Number(value)) : NaN;
  const timestamp = Number.isSafeInteger(ts) && ts > 0 ? ts : undefined;
  const score = Number(r.score);
  if (score === 1 || score === -1) {
    return recordingMbid
      ? { artist: "", track: "", album: "", recordingMbid, score, ...(timestamp ? { timestamp } : {}) }
      : null;
  }
  const artist = clean(r.artist);
  const track = clean(r.track);
  return {
    artist,
    track,
    album: clean(r.album),
    ...(timestamp ? { timestamp } : {}),
    ...(recordingMbid ? { recordingMbid } : {}),
  };
}

type LfmText = string | { "#text"?: string; name?: string } | undefined;
type LfmTrack = {
  name?: string;
  artist?: LfmText;
  album?: LfmText;
  date?: { uts?: string };
  "@attr"?: { nowplaying?: string };
};
type LfmPage = { track?: LfmTrack[] | LfmTrack; "@attr"?: { totalPages?: string; total?: string } };

class LastfmError extends Error {
  constructor(
    msg: string,
    public lasting: boolean
  ) {
    super(msg);
  }
}

async function lastfm<T>(params: Record<string, string>, remaining: number): Promise<T> {
  const r = await lastfmCall(params, remaining);
  if (!r) throw new LastfmError("Last.fm isn't answering right now. The import will keep trying.", false);
  const body = r.body as ({ error?: number; message?: string } & T) | null;
  if (body?.error === 6) throw new LastfmError("There is no Last.fm profile by that name.", true);
  if (body?.error === 17) {
    throw new LastfmError(
      'That Last.fm profile keeps its listening private. Turn off "Hide recent listening" in Last.fm\'s privacy settings, then try again.',
      true
    );
  }
  if (r.status >= 400 || !body || body.error)
    throw new LastfmError(body?.message || `Last.fm didn't answer (${r.status})`, false);
  return body;
}

const text = (v: LfmText) => (typeof v === "string" ? v : (v?.["#text"] ?? v?.name ?? ""));

function tracksOf(p: LfmPage | undefined) {
  if (!p?.track) return [];
  return Array.isArray(p.track) ? p.track : [p.track];
}

class ImportMoved extends Error {}

async function checkpointImport(j: StepJob, set: Partial<Job>, tx: Conn) {
  await j.fence(tx);
  const [updated] = await tx
    .update(importJobs)
    .set({ failures: 0, ...set, updatedAt: now() })
    .where(
      and(
        eq(importJobs.id, j.id),
        inArray(importJobs.status, ["queued", "running"]),
        eq(importJobs.cursor, j.cursor),
        j.phase === null ? isNull(importJobs.phase) : eq(importJobs.phase, j.phase)
      )
    )
    .returning({ id: importJobs.id });
  if (!updated) throw new ImportMoved();
}

async function lastfmPage(
  params: Record<string, string>,
  user: string,
  page: number,
  scrobbles: boolean,
  until: number
) {
  while (Date.now() < until && !(await attempt("import-lastfm", LASTFM_RATE, 1000))) await Bun.sleep(100);
  const remaining = until - Date.now();
  if (remaining <= 0) throw new LastfmError("Last.fm import step ran out of time.", false);
  const body = await lastfm<{ recenttracks?: LfmPage; lovedtracks?: LfmPage }>(
    { ...params, user, page: String(page) },
    remaining
  );
  const result = scrobbles ? body.recenttracks : body.lovedtracks;
  const value = result?.["@attr"]?.totalPages;
  const pages = Number(value);
  if (!value || !Number.isSafeInteger(pages) || pages < 0) {
    throw new LastfmError("Last.fm returned invalid pagination. The import will keep trying.", false);
  }
  return { result, pages };
}

async function lastfmStep(j: StepJob, roundEnds: number) {
  const user = j.lastfmUser!;
  const scrobbles = j.phase === "scrobbles";
  const lastfmTo = j.lastfmTo ?? now();
  const params: Record<string, string> = scrobbles
    ? { method: "user.getrecenttracks", limit: "200", to: String(lastfmTo) }
    : { method: "user.getlovedtracks", limit: "500" };
  const until = Math.min(roundEnds, Date.now() + LASTFM_BATCH_MS);
  const rows: Row[] = [];
  let cursor = j.cursor;
  let pages = j.pages;
  let total = j.total;
  let last = false;
  while (!last && cursor - j.cursor < LASTFM_BATCH_PAGES && Date.now() < until) {
    const left = LASTFM_BATCH_PAGES - (cursor - j.cursor);
    // the first page tells how many there are, so fetch it alone
    const count = pages ? Math.min(LASTFM_WINDOW, left, pages - cursor) : 1;
    if (count <= 0) break;
    const results = await Promise.allSettled(
      Array.from({ length: count }, (_, i) => lastfmPage(params, user, cursor + i + 1, scrobbles, until))
    );
    let stopped = false;
    for (const result of results) {
      if (result.status === "rejected") {
        // Save the pages already fetched; the next round retries the failed page.
        if (cursor === j.cursor) throw result.reason;
        stopped = true;
        break;
      }
      const { result: p, pages: pageCount } = result.value;
      let tracks = tracksOf(p);
      if (scrobbles) {
        tracks = tracks
          .filter((t) => t["@attr"]?.nowplaying !== "true" && t.date?.uts)
          .slice(0, IMPORT_MAX - j.done - rows.length);
        total = Math.min(IMPORT_MAX, Number(p?.["@attr"]?.total) || total);
      }
      for (const t of tracks) {
        const timestamp = Number(t.date?.uts);
        rows.push({
          artist: clean(text(t.artist)),
          track: clean(t.name),
          album: clean(text(t.album)),
          ...(Number.isSafeInteger(timestamp) && timestamp > 0 && { timestamp }),
        });
      }
      pages = pageCount;
      cursor++;
      last = cursor >= pages || (scrobbles && j.done + rows.length >= IMPORT_MAX);
      if (last) {
        stopped = true;
        break;
      }
    }
    if (stopped) break;
  }

  if (scrobbles) {
    const done = j.done + rows.length;
    const next: Partial<Job> = {
      status: "running",
      pages: last ? 0 : pages,
      lastfmTo,
      total: last ? done : total,
      done,
      cursor: last ? 0 : cursor,
      phase: last ? "loved" : "scrobbles",
    };
    const dated = rows.filter((row) => row.timestamp !== undefined);
    await scrobbleMany(
      j.userId,
      dated,
      "import",
      "en",
      async (tx, accepted, results) => {
        await checkpointImport(j, { ...next, accepted: j.accepted + accepted }, tx);
        let i = 0;
        await saveOutcomes(
          tx,
          j.id,
          rows.map((row) =>
            row.timestamp === undefined
              ? { row, outcome: "rejected", reason: "Artist, track and timestamp are required." }
              : scrobbleOutcome(row, results[i++]!)
          )
        );
      },
      importTransactRetry
    );
  } else {
    await importTransact(async (tx) => {
      await checkpointImport(j, last ? { status: "done" } : { cursor, pages }, tx);
      if (rows.length) await saveImportReceipt(tx, j.id, ...(await importLovedReceipt(j, rows, tx)));
    });
  }
}

async function importLovedReceipt(j: StepJob, rows: Row[], tx: Tx) {
  const valid = rows.filter((row) => clean(row.artist) && clean(row.track));
  const rejected = rows
    .filter((row) => !clean(row.artist) || !clean(row.track))
    .map((row) => ({
      row,
      reason: "Artist and track are required.",
    }));
  const added = await importLoved(j.userId, valid, tx);
  const dates = valid.map((row) => row.timestamp).filter((ts): ts is number => !!ts && importLoveTime(ts) === ts);
  return [
    { added, duplicates: valid.length - added, rejected: rejected.length },
    rejected,
    dates.length ? Math.min(...dates) : null,
    dates.length ? Math.max(...dates) : null,
  ] as const;
}

async function finishFile(j: StepJob) {
  await importTransact(async (tx) => {
    await checkpointImport(j, j.thenLoved ? { phase: "loved", cursor: 0 } : { status: "done" }, tx);
    if (j.kind !== "listenbrainz") return;
    const [result] = await tx.execute<{ added: number; matched: number; rejected: number }>(sql`
      WITH feedback AS (
        SELECT ${recordingMbids.trackId} AS track_id, ${importFeedback.lovedAt} AS loved_at
        FROM ${importFeedback}
        LEFT JOIN ${recordingMbids} ON ${recordingMbids.mbid} = ${importFeedback.mbid}
        WHERE ${importFeedback.jobId} = ${j.id}
      ), added AS (
        INSERT INTO ${lovedTracks} (user_id, track_id, created_at)
        SELECT ${j.userId}, track_id, min(loved_at)
        FROM feedback WHERE track_id IS NOT NULL GROUP BY track_id
        ON CONFLICT DO NOTHING
        RETURNING 1
      )
      SELECT (SELECT count(*)::int FROM added) AS added,
        count(track_id)::int AS matched, count(*) FILTER (WHERE track_id IS NULL)::int AS rejected
      FROM feedback
    `);
    if (result?.added)
      await tx
        .update(importJobs)
        .set({ accepted: j.accepted + result.added })
        .where(eq(importJobs.id, j.id));
    if (result) {
      const unresolved = result.rejected
        ? await tx
            .select({ mbid: importFeedback.mbid })
            .from(importFeedback)
            .leftJoin(recordingMbids, eq(recordingMbids.mbid, importFeedback.mbid))
            .where(and(eq(importFeedback.jobId, j.id), isNull(recordingMbids.mbid)))
            .orderBy(importFeedback.mbid)
            .limit(REJECTED_LIMIT)
        : [];
      await saveImportReceipt(
        tx,
        j.id,
        { added: result.added, duplicates: result.matched - result.added, rejected: result.rejected },
        unresolved.map(({ mbid }) => ({
          row: { artist: "", track: "", album: "", recordingMbid: mbid, score: 1 },
          reason: "The recording could not be matched to a track.",
        }))
      );
    }
    await tx.delete(importFeedback).where(eq(importFeedback.jobId, j.id));
  });
}

async function clearStagedImport(tx: Conn, jobId: number) {
  await tx.delete(importChunks).where(eq(importChunks.jobId, jobId));
  await tx.delete(importFeedback).where(eq(importFeedback.jobId, jobId));
}

async function fileStep(j: StepJob, size: number) {
  const n = Math.floor(j.cursor / IMPORT_CHUNK);
  const offset = j.cursor % IMPORT_CHUNK;
  const thisChunk = and(eq(importChunks.jobId, j.id), eq(importChunks.n, n));
  const [chunk] = await importDb
    .select({
      length: sql<number>`jsonb_array_length(${importChunks.rows})`,
      rows: sql<Row[]>`jsonb_path_query_array(
        ${importChunks.rows},
        ${`$[${offset} to ${offset + size - 1}]`}::jsonpath
      )`,
    })
    .from(importChunks)
    .where(thisChunk);
  if (!chunk) {
    if (j.done < j.total) throw new Error(`Import ${j.id} is missing chunk ${n} after ${j.done} of ${j.total} rows`);
    await finishFile(j);
    return 0;
  }
  const slice = chunk.rows;
  if (!slice.length) throw new Error(`Import ${j.id} has no rows in chunk ${n} at offset ${offset}`);
  const end = offset + slice.length >= chunk.length;
  const changed = await importTransactRetry(async (tx) => {
    let accepted = 0;
    let latest = 0;
    let recordReceipt: () => Promise<void>;
    if (j.kind === "loved") {
      const receipt = await importLovedReceipt(j, slice, tx);
      accepted = receipt[0].added;
      recordReceipt = () => saveImportReceipt(tx, j.id, ...receipt);
    } else {
      const dated = slice.filter(
        (r) => !r.score && r.timestamp !== undefined && Number.isSafeInteger(r.timestamp) && r.timestamp > 0
      );
      let outcomes: ImportOutcome[];
      if (j.kind === "listenbrainz") {
        const result = await importListenBrainz(j.userId, dated, tx);
        accepted = result.accepted;
        latest = result.latest;
        outcomes = dated.map((row, i) => scrobbleOutcome(row, result.results[i]!));
      } else {
        const results = await scrobbleMany(j.userId, dated, "import", "en", undefined, (write) => write(tx), false);
        accepted = results.filter((r) => r.accepted).length;
        outcomes = dated.map((row, i) => scrobbleOutcome(row, results[i]!));
      }
      const submitted = new Set(dated);
      for (const row of slice) {
        if (submitted.has(row) || (j.kind === "listenbrainz" && row.score === 1 && row.recordingMbid)) continue;
        outcomes.push({
          row,
          outcome: "rejected",
          reason: row.score ? "Unsupported feedback." : "Artist, track and timestamp are required.",
        });
      }
      recordReceipt = () => saveOutcomes(tx, j.id, outcomes);
    }
    if (latest) await advanceLatestImport(j.userId, "listenbrainz", latest, tx);
    await checkpointImport(
      j,
      {
        status: "running",
        cursor: end ? (n + 1) * IMPORT_CHUNK : j.cursor + slice.length,
        done: j.done + slice.length,
        accepted: j.accepted + accepted,
      },
      tx
    );
    await recordReceipt();
    if (j.kind === "listenbrainz") {
      const feedback = slice.flatMap(({ score, recordingMbid: mbid, timestamp }) =>
        score === 1 && mbid ? [{ jobId: j.id, mbid, lovedAt: importLoveTime(timestamp) }] : []
      );
      if (feedback.length) {
        const inserted = await tx
          .insert(importFeedback)
          .values(feedback)
          .onConflictDoNothing()
          .returning({ mbid: importFeedback.mbid });
        await saveImportReceipt(tx, j.id, { added: 0, duplicates: feedback.length - inserted.length, rejected: 0 });
      }
    }
    if (end) await tx.delete(importChunks).where(thisChunk);
    return j.kind === "listenbrainz" ? latest > 0 : j.kind !== "loved" && accepted > 0;
  });
  if (changed) listeningChanged(j.userId, "scrobbles");
  return slice.length;
}

async function step(j: StepJob, size: number, roundEnds: number) {
  try {
    const { mayListen } = await import("../access/service");
    if (!(await mayListen(j.userId))) {
      await importTransact(async (tx) => {
        await checkpointImport(j, { status: "failed", error: "Listening permission revoked." }, tx);
        await clearStagedImport(tx, j.id);
      });
      return 0;
    }
    if (j.kind === "lastfm" || j.phase === "loved") {
      await lastfmStep(j, roundEnds);
      return 0;
    }
    return await fileStep(j, size);
  } catch (e) {
    if (e instanceof ImportMoved) return 0;
    if (e instanceof LeaseLost) throw e;
    // a lasting problem ends it; anything else (Last.fm busy, a name added by another process meanwhile) is tried again
    const lasting = e instanceof LastfmError && e.lasting;
    if (!lasting) {
      log.error("Import step failed", { jobId: j.id, kind: j.kind, attempt: j.failures + 1, error: e });
      Sentry.captureException(e);
    }
    const failures = j.failures + 1;
    const terminal = lasting || failures >= 30;
    const error =
      e instanceof LastfmError ? e.message : "Something went wrong partway through. What was imported so far stays.";
    try {
      await importTransact(async (tx) => {
        await checkpointImport(j, terminal ? { status: "failed", failures, error } : { failures }, tx);
        if (terminal) await clearStagedImport(tx, j.id);
      });
    } catch (error) {
      if (!(error instanceof ImportMoved)) throw error;
    }
    return 0;
  }
}

export async function runImportRound(lease?: Lease, fence: Fence = async () => {}) {
  const abandoned = and(eq(importJobs.status, "uploading"), lt(importJobs.updatedAt, now() - 86_400));
  await importTransact(async (tx) => {
    const stale = await tx
      .update(importJobs)
      .set({ status: "cancelled", error: "The upload didn't finish." })
      .where(abandoned)
      .returning({ id: importJobs.id });
    if (stale.length) {
      const ids = stale.map((j) => j.id);
      await tx.delete(importChunks).where(inArray(importChunks.jobId, ids));
    }
  });
  const until = performance.now() + ROUND_MS;
  const roundEnds = Date.now() + ROUND_MS;
  const round = { until, roundEnds, lease, fence };
  const results = await Promise.allSettled([importLane(round, false), importLane(round, true)]);
  for (const result of results) if (result.status === "rejected") throw result.reason;
  return results.some((result) => result.status === "fulfilled" && result.value);
}

type Round = { until: number; roundEnds: number; lease?: Lease; fence: Fence };

async function importLane({ until, roundEnds, lease, fence }: Round, remote: boolean) {
  const source = remote
    ? or(eq(importJobs.kind, "lastfm"), eq(importJobs.phase, "loved"))
    : and(ne(importJobs.kind, "lastfm"), or(isNull(importJobs.phase), ne(importJobs.phase, "loved")));
  const deferred: number[] = [];
  const msPerRow = new Map<number, number>();
  let worked = false;
  do {
    lease?.check();
    const found = await importDb
      .select(stepColumns)
      .from(importJobs)
      .where(
        and(
          inArray(importJobs.status, ["queued", "running"]),
          source,
          deferred.length ? notInArray(importJobs.id, deferred) : undefined
        )
      )
      .orderBy(asc(importJobs.updatedAt), asc(importJobs.id))
      .limit(remote ? 1 : FILE_CONCURRENCY);
    if (!found.length) return worked;
    const jobs = found.map((j) => ({ ...j, fence }));
    const started = performance.now();
    const budget = Math.min(SLICE_MS, until - started);
    if (budget <= 0) return true;
    worked = true;

    // Wait for every step before releasing the round lease, even if a progress write fails.
    const results = await Promise.allSettled(
      jobs.map(async (j) => {
        const rate = msPerRow.get(j.id) ?? SLICE_MS / 250;
        const size = Math.max(1, Math.min(IMPORT_SLICE, Math.floor(budget / rate)));
        const rows = await step(j, size, roundEnds);
        return { rows, elapsed: performance.now() - started };
      })
    );
    for (const [i, result] of results.entries()) {
      if (result.status === "rejected") throw result.reason;
      const j = jobs[i]!;
      const { rows, elapsed } = result.value;
      // Remote pages, failed steps and file phase transitions wait for the next tick.
      if (!rows || j.failures) deferred.push(j.id);
      if (rows) msPerRow.set(j.id, Math.max(1, elapsed) / rows);
    }
  } while (performance.now() < until);
  return worked;
}

export function startImports() {
  const g = globalThis as {
    __spinImports?: ReturnType<typeof setTimeout>;
    __spinImportTick?: () => Promise<void>;
  };
  clearInterval(g.__spinImports);
  const tick = async () => {
    let delay = 10_000;
    try {
      if (await fencedExclusive("imports", 5 * 60_000, runImportRound)) delay = 2000;
    } catch (e) {
      log.error("Import round failed", { error: e });
      Sentry.captureException(e);
    } finally {
      if (g.__spinImportTick === tick) g.__spinImports = setTimeout(tick, delay);
    }
  };
  g.__spinImportTick = tick;
  g.__spinImports = setTimeout(tick, 2000);
}

export const router = new Router().include(importReceiptRoutes);

async function uploadComplete(job: Pick<ImportJob, "id" | "total">) {
  const [have] = await db.select({ c: count() }).from(importChunks).where(eq(importChunks.jobId, job.id));
  return (have?.c ?? 0) >= Math.ceil(job.total / IMPORT_CHUNK);
}

router.get<ImportState>("/api/import", async (c) => {
  const j = await latest(need(c).id);
  if (j?.status === "uploading") return { job: shown(j), uploadReady: await uploadComplete(j) };
  return { job: j ? shown(j) : null };
});

/** Starts a file import: the rows follow in chunks (POST /api/import/:id/chunk), then POST /api/import/:id/start. */
router.post<ImportState>("/api/import", async (c) => {
  const u = need(c);
  const kind: ImportKind =
    c.body.kind === "loved" ? "loved" : c.body.kind === "listenbrainz" ? "listenbrainz" : "scrobbles";
  const lastfmUser = c.body.lastfmUser === undefined ? null : clean(c.body.lastfmUser, 40);
  if (lastfmUser !== null && !/^[A-Za-z][\w-]{1,30}$/.test(lastfmUser)) bad("isntLastFmUsername");
  const total = int(c.body.total);
  if (total === null || total < 1) bad("nothingImport");
  if (total! > IMPORT_MAX) bad("importTooBig", { count: IMPORT_MAX });
  const thenLoved = c.body.thenLoved === true && kind === "scrobbles" && lastfmUser !== null;
  const source = kind === "scrobbles" && !lastfmUser && c.body.source === "spotify" ? "spotify" : null;
  return {
    job: shown(await startJob(u.id, { kind, status: "uploading", total: total!, lastfmUser, thenLoved }, source)),
  };
});

router.post<{ ok: true }>(
  "/api/import/:id/chunk",
  async (c) => {
    const j = await ownJob(need(c).id, c.params[0]);
    const n = int(c.body.n);
    const list: unknown[] = Array.isArray(c.body.rows) ? c.body.rows : [];
    if (j.status !== "uploading") bad("importIsntTakingUploads");
    const chunks = Math.ceil(j.total / IMPORT_CHUNK);
    if (n === null || n < 0 || n >= chunks) bad("unexpectedChunk");
    // every chunk is full but the last, so a row's place in the file says which chunk it is in
    const want = n === chunks - 1 ? j.total - n! * IMPORT_CHUNK : IMPORT_CHUNK;
    if (list.length !== want) bad("chunkWrongSize", { n: String(n), want });
    // unreadable rows stay as gaps so the counts still line up; they are skipped when filed
    const rows = list.map((r) => readRow(r) ?? { artist: "", track: "", album: "" });
    await transact(async (tx) => {
      // Lock the job before touching chunks, in the same order as cancellation.
      const [uploading] = await tx
        .update(importJobs)
        .set({ updatedAt: now() })
        .where(and(eq(importJobs.id, j.id), eq(importJobs.status, "uploading")))
        .returning({ id: importJobs.id });
      if (!uploading) bad("importIsntTakingUploads");

      const [inserted] = await tx
        .insert(importChunks)
        .values({ jobId: j.id, n: n!, rows })
        .onConflictDoNothing()
        .returning({ n: importChunks.n });
      if (inserted) return;

      const [existing] = await tx
        .select({ same: sql<boolean>`${importChunks.rows} = ${JSON.stringify(rows)}::jsonb` })
        .from(importChunks)
        .where(and(eq(importChunks.jobId, j.id), eq(importChunks.n, n!)));
      if (!existing?.same) fail(409, "importChunkConflict", { n: String(n) });
    });
    return { ok: true };
  },
  { bodyLimit: CHUNK_BODY_LIMIT }
);

router.post<ImportState>("/api/import/:id/start", async (c) => {
  const j = await ownJob(need(c).id, c.params[0]);
  if (j.status !== "uploading") return { job: shown(j) };
  if (!(await uploadComplete(j))) bad("fileNotFullyUploaded");
  const [started] = await db
    .update(importJobs)
    .set({ status: "queued", updatedAt: now() })
    .where(and(eq(importJobs.id, j.id), eq(importJobs.status, "uploading")))
    .returning(statusColumns);
  return { job: shown(started ?? (await ownJob(j.userId, c.params[0]))) };
});

router.delete<ImportState>("/api/import/:id", async (c) => {
  const j = await ownJob(need(c).id, c.params[0]);
  await transact(async (tx) => {
    const [cancelled] = await tx
      .update(importJobs)
      .set({ status: "cancelled", updatedAt: now() })
      .where(and(eq(importJobs.id, j.id), inArray(importJobs.status, ACTIVE)))
      .returning({ id: importJobs.id });
    if (cancelled) await clearStagedImport(tx, j.id);
  });
  return { job: shown((await latest(j.userId))!) };
});
