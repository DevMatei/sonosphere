import * as Sentry from "@sentry/bun";
import postgres from "postgres";
import { databaseUrl } from "../db/client";
import { exclusive, getJson, setAdd, setJson, setTake } from "../kv";
import { now } from "../util";
import { logger } from "../../shared/log";
import type { HousekeepingJob } from "../background-jobs";
import { es, esOn, EsUnavailable, putTemplate } from "./es";

const log = logger("search");

// Every insert, rename and delete of an artist, album or track is announced by a trigger (migration 0050) as
// "tracks:123"; each process queues what it hears in one shared set and one of them writes the queue out every few
// seconds. A daily sweep rewrites everything, refreshing how well known each one is and dropping what the queue missed.
type Kind = "artists" | "albums" | "tracks";
type Doc = { id: number; name: string; artist: string | null; pop: number };

const QUEUE = "search:dirty";
const QUEUE_CAP = 200_000;
const SWEPT = "search:swept";
const SWEEP_HELD = "search:sweep-held";
const RETRY = "search:retry";
const DAY = 86_400;

const SELECT: Record<Kind, string> = {
  artists: `SELECT x.id, x.name, NULL AS artist,
      x.base_listeners + x.local_listeners AS pop
    FROM artists x`,
  albums: `SELECT x.id, x.title AS name, a.name AS artist,
      x.base_listeners AS pop
    FROM albums x JOIN artists a ON a.id = x.artist_id`,
  tracks: `SELECT x.id, x.title AS name, a.name AS artist,
      x.base_listeners + x.local_listeners AS pop
    FROM tracks x JOIN artists a ON a.id = x.artist_id`,
};
const KINDS = Object.keys(SELECT) as Kind[];

// Indexing gets a pool of its own so a sweep cannot queue behind live traffic for the main pool's connections.
const gdb = globalThis as { __spinSearchPg?: ReturnType<typeof postgres> };
const indexPg = () => (gdb.__spinSearchPg ??= postgres(databaseUrl, { max: 3, idle_timeout: 60, onnotice: () => {} }));

// One aggregate per page rather than one per album; tracks keep their own trigger-maintained total.
async function addAlbumListeners(docs: Doc[]) {
  if (!docs.length) return;
  const counts = await indexPg().unsafe<{ id: number; n: number }[]>(
    `SELECT album_id AS id, count(*) AS n FROM user_albums WHERE album_id = ANY($1::int[]) GROUP BY album_id`,
    [docs.map((d) => d.id)]
  );
  const by = new Map(counts.map((c) => [Number(c.id), Number(c.n)]));
  for (const doc of docs) doc.pop = Number(doc.pop) + (by.get(doc.id) ?? 0);
}

const withListeners = async (kind: Kind, docs: Doc[]) => {
  if (kind === "albums") await addAlbumListeners(docs);
  return docs;
};

const byIds = async (kind: Kind, ids: number[]) =>
  withListeners(kind, await indexPg().unsafe<Doc[]>(`${SELECT[kind]} WHERE x.id = ANY($1::int[])`, [ids]));
const byArtists = async (kind: Kind, artistIds: number[], id: number, n: number) =>
  withListeners(
    kind,
    await indexPg().unsafe<Doc[]>(
      `${SELECT[kind]} WHERE x.artist_id = ANY($1::int[]) AND x.id > $2 ORDER BY x.id LIMIT $3`,
      [artistIds, id, n]
    )
  );

const PAGE = 5000;
const SWEEP_PAUSE = 100;

let templated = false;

type Write = { kind: Kind; docs: Doc[]; gone: number[] };

async function write(...writes: Write[]) {
  if (!templated) {
    await putTemplate();
    templated = true;
  }
  const seen = now();
  const lines = writes.flatMap(({ kind, docs, gone }) => {
    const _index = `ours_${kind}`;
    return [
      ...docs.flatMap((d) => [
        { index: { _index, _id: String(d.id) } },
        { name: d.name, artist: d.artist ?? undefined, pop: Number(d.pop), seen },
      ]),
      ...gone.map((id) => ({ delete: { _index, _id: String(id) } })),
    ];
  });
  if (!lines.length) return;
  const r = await es<{ errors: boolean; items?: unknown[] }>(
    "POST",
    "/_bulk?filter_path=errors,items.*.error",
    lines,
    60_000
  );
  if (r.errors) throw new Error(`search index: ${JSON.stringify(r.items).slice(0, 300)}`);
}

// Albums and tracks carry their artist's name, and renaming the artist fires no trigger of theirs.
async function childWrites(artistIds: number[]): Promise<Write[]> {
  const writes: Write[] = [];
  for (const kind of ["albums", "tracks"] as const) {
    const docs: Doc[] = [];
    let last = 0;
    for (;;) {
      const page = await byArtists(kind, artistIds, last, PAGE);
      if (!page.length) break;
      docs.push(...page);
      last = page.at(-1)!.id;
    }
    if (docs.length) writes.push({ kind, docs, gone: [] });
  }
  return writes;
}

async function flush() {
  for (;;) {
    const taken = await setTake(QUEUE, 2000);
    if (!taken.length) return;
    try {
      const writes: Write[] = [];
      for (const kind of KINDS) {
        const ids = taken.filter((t) => t.startsWith(`${kind}:`)).map((t) => Number(t.slice(kind.length + 1)));
        if (!ids.length) continue;
        const docs = await byIds(kind, ids);
        const found = new Set(docs.map((d) => d.id));
        writes.push({ kind, docs, gone: ids.filter((id) => !found.has(id)) });
        if (kind === "artists" && docs.length) writes.push(...(await childWrites(docs.map((d) => d.id))));
      }
      await write(...writes);
    } catch (e) {
      await setAdd(QUEUE, taken, QUEUE_CAP);
      throw e;
    }
  }
}

async function sweep() {
  const started = now();
  for (const kind of KINDS) {
    for await (const page of indexPg().unsafe<Doc[]>(SELECT[kind]).cursor(PAGE)) {
      await write({ kind, docs: await withListeners(kind, page), gone: [] });
      await Bun.sleep(SWEEP_PAUSE);
    }
    const r = await es<{ timed_out?: boolean; failures?: unknown[] }>(
      "POST",
      `/ours_${kind}/_delete_by_query?conflicts=proceed`,
      { query: { range: { seen: { lt: started } } } },
      600_000
    );
    if (r.timed_out || r.failures?.length) {
      await setJson(SWEEP_HELD, true, 2 * 3600_000);
      throw new Error(`search index: sweep of ${kind} incomplete ${JSON.stringify(r.failures ?? []).slice(0, 300)}`);
    }
  }
  await setJson(SWEPT, started, 3 * DAY * 1000);
  log.info("Search index swept", { seconds: now() - started });
}

async function sweepIfDue() {
  const at = await getJson<number>(SWEPT);
  if (await getJson<boolean>(SWEEP_HELD)) return;
  if (!at || at < now() - DAY) await sync("search-sweep", 10 * 60_000, sweep);
}

async function sync(lock: string, ttlMs: number, job: () => Promise<void>) {
  await exclusive(lock, ttlMs, async () => {
    if (await getJson<boolean>(RETRY)) return;
    try {
      await job();
    } catch (e) {
      if (e instanceof EsUnavailable) await setJson(RETRY, true, 30_000);
      throw e;
    }
  });
}

const report = (e: unknown) => {
  log.error("Search index sync failed", { error: e });
  Sentry.captureException(e);
};

export async function flushSearchIndex() {
  if (!esOn) return;
  await sync("search-flush", 60_000, flush);
}

export async function sweepSearchIndex() {
  if (!esOn) return;
  await sweepIfDue();
}

export const searchJobs: HousekeepingJob[] = esOn
  ? [
      { name: "search-flush", every: 3000, budget: 30_000, lane: "search-index", run: flushSearchIndex },
      {
        name: "search-sweep",
        every: 15 * 60_000,
        budget: 10 * 60_000,
        lane: "search-index",
        run: sweepSearchIndex,
      },
    ]
  : [];

const g = globalThis as {
  __spinSearchListen?: Promise<{ unlisten: () => Promise<void> }>;
};

export function startSearchSync() {
  if (!esOn) return;
  g.__spinSearchListen?.then((l) => l.unlisten()).catch(report);
  g.__spinSearchListen = indexPg().listen("search", (msg) => {
    setAdd(QUEUE, [msg], QUEUE_CAP).catch(report);
  });
  g.__spinSearchListen.catch(report);
}
