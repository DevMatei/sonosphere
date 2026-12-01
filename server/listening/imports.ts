import { and, asc, count, desc, eq, inArray, isNull, lt, notInArray, sql } from "drizzle-orm";
import { db, importDb, importTransact, importTransactRetry, transact, type Conn } from "../db/client";
import { importChunks, importJobs } from "../db/schema";
import { need } from "../guards";
import { bad, fail, int, missing, Router, throttle } from "../http";
import { attempt, exclusive } from "../kv";
import { advanceLatestImport } from "../listenbrainz/repo";
import { lastfmCall } from "../metadata/sources";
import { clean, now, UUID } from "../util";
import * as Sentry from "@sentry/bun";
import { importListenBrainz, importLoved, scrobbleMany } from "./service";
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
const ROUND_CONCURRENCY = 2;
const IMPORT_SLICE = 250;
const IMPORT_BATCH = 100;
const LASTFM_BATCH_PAGES = 5;
const LASTFM_WINDOW = 4;
const LASTFM_RATE = 4;
const LASTFM_BATCH_MS = 5000;

type Row = ImportRow;
type Job = typeof importJobs.$inferSelect;
type Progress = Map<number, Pick<Job, "cursor" | "done" | "accepted" | "failures">>;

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
type StepJob = Pick<Job, keyof typeof stepColumns>;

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

/** Saves progress, unless the import was cancelled meanwhile. */
const advance = (id: number, set: Partial<Job>, conn: Conn = importDb) =>
  conn
    .update(importJobs)
    .set({ ...set, updatedAt: now() })
    .where(and(eq(importJobs.id, id), inArray(importJobs.status, ["queued", "running"])));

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

async function startJob(userId: number, values: Pick<Job, "kind" | "status" | "total"> & Partial<Job>) {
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
  if (!artist || !track) return null;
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

async function lastfm<T>(params: Record<string, string>): Promise<T> {
  const r = await lastfmCall(params, 20_000);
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

async function checkpointLastfm(j: StepJob, set: Partial<Job>, tx: Conn) {
  const [updated] = await tx
    .update(importJobs)
    .set({ ...set, failures: 0, updatedAt: now() })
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

async function lastfmPage(params: Record<string, string>, user: string, page: number, scrobbles: boolean) {
  while (!(await attempt("import-lastfm", LASTFM_RATE, 1000))) await Bun.sleep(100);
  const body = await lastfm<{ recenttracks?: LfmPage; lovedtracks?: LfmPage }>({ ...params, user, page: String(page) });
  const result = scrobbles ? body.recenttracks : body.lovedtracks;
  const value = result?.["@attr"]?.totalPages;
  const pages = Number(value);
  if (!value || !Number.isSafeInteger(pages) || pages < 0) {
    throw new LastfmError("Last.fm returned invalid pagination. The import will keep trying.", false);
  }
  return { result, pages };
}

async function lastfmStep(j: StepJob) {
  const user = j.lastfmUser!;
  const scrobbles = j.phase === "scrobbles";
  const lastfmTo = j.lastfmTo ?? now();
  const params: Record<string, string> = scrobbles
    ? { method: "user.getrecenttracks", limit: "200", to: String(lastfmTo) }
    : { method: "user.getlovedtracks", limit: "500" };
  const until = Date.now() + LASTFM_BATCH_MS;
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
      Array.from({ length: count }, (_, i) => lastfmPage(params, user, cursor + i + 1, scrobbles))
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
        rows.push({
          artist: text(t.artist),
          track: t.name ?? "",
          album: text(t.album),
          timestamp: Number(t.date?.uts),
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
    await scrobbleMany(
      j.userId,
      rows,
      "import",
      "en",
      (tx, accepted) => checkpointLastfm(j, { ...next, accepted: j.accepted + accepted }, tx),
      importTransactRetry
    );
  } else {
    await importTransact(async (tx) => {
      await checkpointLastfm(j, last ? { status: "done" } : { cursor, pages }, tx);
      if (rows.length) await importLoved(j.userId, rows, tx);
    });
  }
}

async function fileStep(j: StepJob, size: number, progress: Progress) {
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
    progress.delete(j.id);
    await advance(j.id, j.thenLoved ? { phase: "loved", cursor: 0 } : { status: "done" });
    return 0;
  }
  const slice = chunk.rows;
  if (!slice.length) throw new Error(`Import ${j.id} has no rows in chunk ${n} at offset ${offset}`);
  let accepted = 0;
  let latest = 0;
  for (let start = 0; start < slice.length; start += IMPORT_BATCH) {
    const part = slice.slice(start, start + IMPORT_BATCH);
    if (j.kind === "loved") {
      accepted += await importTransact((tx) => importLoved(j.userId, part, tx));
      continue;
    }
    const dated = part.filter((r) => {
      if (j.kind === "listenbrainz" && r.score) return true;
      return r.timestamp !== undefined && Number.isSafeInteger(r.timestamp) && r.timestamp > 0;
    });
    if (j.kind === "listenbrainz") {
      const result = await importListenBrainz(j.userId, dated, importTransactRetry);
      accepted += result.accepted;
      latest = Math.max(latest, result.latest);
    } else {
      accepted += (await scrobbleMany(j.userId, dated, "import", "en", undefined, importTransactRetry)).filter(
        (r) => r.accepted
      ).length;
    }
  }
  // Only accepted plays may move the cursor, and never backwards.
  if (latest) await advanceLatestImport(j.userId, "listenbrainz", latest);
  const end = offset + slice.length >= chunk.length;
  const next = {
    status: "running" as const,
    cursor: end ? (n + 1) * IMPORT_CHUNK : j.cursor + slice.length,
    done: j.done + slice.length,
    accepted: j.accepted + accepted,
    failures: 0,
  };
  if (end) {
    await importTransact(async (tx) => {
      await advance(j.id, next, tx);
      await tx.delete(importChunks).where(thisChunk);
    });
    progress.delete(j.id);
  } else {
    progress.set(j.id, { cursor: next.cursor, done: next.done, accepted: next.accepted, failures: 0 });
  }
  return slice.length;
}

async function step(j: StepJob, size: number, progress: Progress) {
  try {
    if (j.kind === "lastfm" || j.phase === "loved") {
      await lastfmStep(j);
      return 0;
    }
    return await fileStep(j, size, progress);
  } catch (e) {
    if (e instanceof ImportMoved) return 0;
    // a lasting problem ends it; anything else (Last.fm busy, a name added by another process meanwhile) is tried again
    const lasting = e instanceof LastfmError && e.lasting;
    if (!lasting) {
      log.error("Import step failed", { jobId: j.id, kind: j.kind, attempt: j.failures + 1, error: e });
      Sentry.captureException(e);
    }
    const failures = j.failures + 1;
    if (!lasting && failures < 30) {
      progress.delete(j.id);
      await advance(j.id, { failures, cursor: j.cursor, done: j.done, accepted: j.accepted });
      return 0;
    }
    const error =
      e instanceof LastfmError ? e.message : "Something went wrong partway through. What was imported so far stays.";
    progress.delete(j.id);
    await importTransact(async (tx) => {
      const [failed] = await advance(j.id, { status: "failed", error }, tx).returning({ id: importJobs.id });
      if (failed) await tx.delete(importChunks).where(eq(importChunks.jobId, failed.id));
    });
    return 0;
  }
}

export async function runImportRound() {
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
  const deferred: number[] = [];
  const msPerRow = new Map<number, number>();
  const progress: Progress = new Map();
  let worked = false;
  try {
    do {
      const jobs = (
        await importDb
          .select(stepColumns)
          .from(importJobs)
          .where(
            and(
              inArray(importJobs.status, ["queued", "running"]),
              deferred.length ? notInArray(importJobs.id, deferred) : undefined
            )
          )
          .orderBy(asc(importJobs.updatedAt), asc(importJobs.id))
          .limit(ROUND_CONCURRENCY)
      ).map((j) => {
        const p = progress.get(j.id);
        return p ? { ...j, ...p } : j;
      });
      if (!jobs.length) return worked;
      const started = performance.now();
      const budget = Math.min(SLICE_MS, until - started);
      if (budget <= 0) return true;
      worked = true;

      // Wait for every step before releasing the round lease, even if a progress write fails.
      const results = await Promise.allSettled(
        jobs.map(async (j) => {
          const rate = msPerRow.get(j.id) ?? SLICE_MS / 250;
          const size = Math.max(1, Math.min(IMPORT_SLICE, Math.floor(budget / rate)));
          const rows = await step(j, size, progress);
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
  } finally {
    for (const [id, p] of progress) await advance(id, p);
  }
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
      if (await exclusive("imports", 5 * 60_000, runImportRound)) delay = 2000;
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

export const router = new Router();

router.get<ImportState>("/api/import", async (c) => {
  const j = await latest(need(c).id);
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
  return { job: shown(await startJob(u.id, { kind, status: "uploading", total: total!, lastfmUser, thenLoved })) };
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
  const [have] = await db.select({ c: count() }).from(importChunks).where(eq(importChunks.jobId, j.id));
  if ((have?.c ?? 0) < Math.ceil(j.total / IMPORT_CHUNK)) bad("fileNotFullyUploaded");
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
    if (cancelled) await tx.delete(importChunks).where(eq(importChunks.jobId, j.id));
  });
  return { job: shown((await latest(j.userId))!) };
});
