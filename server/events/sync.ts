import { and, asc, desc, eq, gt, gte, inArray, isNotNull, or, sql } from "drizzle-orm";
import { artistIdByMbid, updateArtistMbid } from "../catalog/artist-mbid";
import { getOrCreateArtistTx } from "../catalog/repo";
import { db, transact, type Tx } from "../db/client";
import { artists, eventArtists, events, shouts, userArtists } from "../db/schema";
import { exclusive, getJson, setJson } from "../kv";
import * as mbdb from "../metadata/mbdb";
import { want } from "../metadata/wanted";
import { looseKey } from "../search/rank";
import { clean, norm, now } from "../util";
import { validZone, wallTime } from "../time";
import { zoneAt } from "./time";
import { logger } from "../../shared/log";
import * as Sentry from "@sentry/bun";
import { changedEvent, eventNoticeFields, storeEventNotice } from "./notifications";
import { publishNotice } from "../notifications/repo";

const log = logger("events");

type Act = { name: string; mbid?: string };
type Found = {
  source: "musicbrainz" | "ticketmaster";
  sourceId: string;
  title: string;
  venue: string;
  city: string;
  country: string;
  startsAt: number;
  timezone: string | null;
  timeKnown: boolean;
  url: string;
  lat: number | null;
  lon: number | null;
  lineup: Act[];
};

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
function countryName(code: string | null | undefined) {
  if (!code) return "";
  try {
    return regionNames.of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

/** By MusicBrainz id first, else by name (added if new, with the id noted). */
async function actTx(tx: Tx, a: Act): Promise<number> {
  if (!a.mbid) return getOrCreateArtistTx(tx, a.name);
  const known = await artistIdByMbid(tx, a.mbid);
  if (known !== undefined) return known;
  const id = await getOrCreateArtistTx(tx, a.name);
  if (await updateArtistMbid(tx, id, { mbid: a.mbid })) return id;
  return (await artistIdByMbid(tx, a.mbid)) ?? id;
}

async function resolveLineups(tx: Tx, page: Found[]) {
  const acts = page.flatMap((event) => event.lineup.slice(0, 30));
  const names = new Set(acts.flatMap(({ name }) => [norm(name), norm(clean(name))]));
  const mbids = [...new Set(acts.flatMap(({ mbid }) => (mbid ? [mbid] : [])))];
  const byName = new Map<string, number>();
  const byMbid = new Map<string, number>();
  const loadArtists = async () => {
    const rows = await tx
      .select({ id: artists.id, name: artists.nameNorm, mbid: artists.mbid })
      .from(artists)
      .where(or(inArray(artists.nameNorm, [...names]), inArray(artists.mbid, mbids)));
    for (const row of rows) {
      byName.set(row.name, row.id);
      if (row.mbid) byMbid.set(row.mbid, row.id);
    }
  };
  if (acts.length) await loadArtists();

  const missing = new Map<string, typeof artists.$inferInsert>();
  const nameClaims = new Map<string, Set<string | undefined>>();
  const mbidNames = new Map<string, Set<string>>();
  for (const { name, mbid } of acts) {
    const key = norm(clean(name));
    const claims = nameClaims.get(key) ?? new Set();
    claims.add(mbid);
    nameClaims.set(key, claims);
    if (!mbid) continue;
    const aliases = mbidNames.get(mbid) ?? new Set();
    aliases.add(key);
    mbidNames.set(mbid, aliases);
  }
  for (const { name, mbid } of acts) {
    const shown = clean(name);
    const key = norm(shown);
    if (byName.has(norm(name)) || byName.has(key) || missing.has(key)) continue;
    // Let the existing resolver handle ambiguous names and aliases in lineup order.
    if (nameClaims.get(key)!.size > 1) continue;
    if (mbid && (byMbid.has(mbid) || mbidNames.get(mbid)!.size > 1)) continue;
    missing.set(key, { name: shown, nameNorm: key, mbid, createdAt: now() });
  }
  if (missing.size) {
    const rows = [...missing.values()].sort((a, b) => a.nameNorm.localeCompare(b.nameNorm));
    await tx.insert(artists).values(rows).onConflictDoNothing();
    await loadArtists();
  }

  const lineups = new Map<string, number[]>();
  for (const event of page) {
    const ids = new Set<number>();
    for (const act of event.lineup.slice(0, 30)) {
      const key = norm(act.name);
      const known = act.mbid ? byMbid.get(act.mbid) : (byName.get(key) ?? byName.get(norm(clean(act.name))));
      const id = known ?? (await actTx(tx, act));
      if (act.mbid && known === undefined) {
        const claimed = await artistIdByMbid(tx, act.mbid);
        if (claimed !== undefined) byMbid.set(act.mbid, claimed);
      }
      ids.add(id);
    }
    lineups.set(event.sourceId, [...ids]);
  }
  return lineups;
}

async function upsertPage(input: Found[]): Promise<number[]> {
  if (!input.length) return [];
  const page = [...new Map(input.map((event) => [event.sourceId, event])).values()];
  const source = page[0]!.source;
  const createdAt = now();
  const { ids, notices } = await transact(async (tx) => {
    const rows = page
      .map((e) => ({
        source,
        sourceId: e.sourceId,
        createdAt,
        title: clean(e.title, 200) || "Untitled event",
        venue: clean(e.venue, 120),
        city: clean(e.city, 80),
        country: clean(e.country, 80),
        startsAt: e.startsAt,
        timezone: e.timezone,
        timeKnown: e.timeKnown,
        url: e.url,
        lat: e.lat,
        lon: e.lon,
      }))
      .sort((a, b) => a.sourceId.localeCompare(b.sourceId));
    const existing = await tx
      .select({ ...eventNoticeFields, sourceId: events.sourceId })
      .from(events)
      .where(
        and(
          eq(events.source, source),
          inArray(
            events.sourceId,
            rows.map((row) => row.sourceId)
          )
        )
      )
      .orderBy(asc(events.sourceId))
      .for("update");
    const columns = {
      title: events.title,
      venue: events.venue,
      city: events.city,
      country: events.country,
      startsAt: events.startsAt,
      timezone: events.timezone,
      timeKnown: events.timeKnown,
      url: events.url,
      lat: events.lat,
      lon: events.lon,
    };
    const updates = Object.entries(columns).map(([key, column]) => ({
      key,
      column,
      value: sql`excluded.${sql.identifier(column.name)}`,
    }));
    // The upsert locks existing rows even when their fields are unchanged, serializing lineup updates.
    await tx
      .insert(events)
      .values(rows)
      .onConflictDoUpdate({
        target: [events.source, events.sourceId],
        set: Object.fromEntries(updates.map(({ key, value }) => [key, value])),
        setWhere: or(...updates.map(({ column, value }) => sql`${column} is distinct from ${value}`)),
      });

    const stored = await tx
      .select({ id: events.id, sourceId: events.sourceId })
      .from(events)
      .where(
        and(
          eq(events.source, source),
          inArray(
            events.sourceId,
            page.map((event) => event.sourceId)
          )
        )
      );
    const current = await tx
      .select()
      .from(eventArtists)
      .where(
        inArray(
          eventArtists.eventId,
          stored.map(({ id }) => id)
        )
      )
      .orderBy(eventArtists.position);
    const previous = new Map<number, (typeof current)[number][]>();
    for (const act of current) {
      let lineup = previous.get(act.eventId);
      if (!lineup) previous.set(act.eventId, (lineup = []));
      lineup.push(act);
    }
    const lineups = await resolveLineups(tx, page);
    const changed: number[] = [];
    const links: (typeof eventArtists.$inferInsert)[] = [];
    for (const { id, sourceId } of stored) {
      const lineup = lineups.get(sourceId!)!;
      const old = previous.get(id) ?? [];
      if (old.length === lineup.length && old.every((act, i) => act.position === i && act.artistId === lineup[i]))
        continue;
      changed.push(id);
      links.push(...lineup.map((artistId, position) => ({ eventId: id, artistId, position })));
    }
    if (changed.length) await tx.delete(eventArtists).where(inArray(eventArtists.eventId, changed));
    if (links.length) await tx.insert(eventArtists).values(links);
    const incoming = new Map(rows.map((row) => [row.sourceId, row]));
    const notices = [];
    for (const before of existing) {
      const after = incoming.get(before.sourceId!)!;
      if (Math.max(before.startsAt, after.startsAt) < createdAt) continue;
      const change = changedEvent(before, after);
      if (change) notices.push(...(await storeEventNotice(tx, change)));
    }
    return { ids: [...new Set([...lineups.values()].flat())], notices };
  });
  notices.forEach(publishNotice);
  return ids;
}

async function cancelImportedEvents(source: Found["source"], sourceIds: string[]) {
  if (!sourceIds.length) return;
  const notices = await transact(async (tx) => {
    const cancelled = await tx
      .select({ id: events.id, title: events.title })
      .from(events)
      .where(and(eq(events.source, source), inArray(events.sourceId, sourceIds)))
      .orderBy(asc(events.sourceId))
      .for("update");
    const notices = [];
    for (const { id, title } of cancelled) {
      notices.push(...(await storeEventNotice(tx, { eventId: id, title, cancelled: true })));
    }
    const ids = cancelled.map(({ id }) => id);
    if (ids.length) {
      await tx.delete(events).where(inArray(events.id, ids));
      await tx.delete(shouts).where(and(eq(shouts.targetType, "event"), inArray(shouts.targetId, ids)));
    }
    return notices;
  });
  notices.forEach(publishNotice);
}

/** Drops events starting after `from` that the source no longer lists. */
async function dropGone(source: Found["source"], from: number, kept: string[]) {
  const [result] = await db.execute<{ dropped: number }>(sql`
    WITH removed AS (
      DELETE FROM ${events}
      WHERE ${events.source} = ${source} AND ${events.startsAt} >= ${from}
        AND NOT EXISTS (
          SELECT 1 FROM unnest(${sql.param(kept)}::text[]) AS kept(id)
          WHERE kept.id = coalesce(${events.sourceId}, '')
        )
      RETURNING 1
    )
    SELECT count(*)::integer AS dropped FROM removed`);
  return result?.dropped ?? 0;
}

const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

// a date with no time is kept at local noon, so it stays listed as upcoming through most of its day
const starts = (date: string, time: string | null | undefined, zone: string | null) => ({
  startsAt: wallTime(date, time || "12:00", zone),
  timezone: zone,
  timeKnown: !!time,
});

function fromMb(e: mbdb.MbEvent): Found | null {
  const { startsAt, ...when } = starts(e.date, e.time, zoneAt(e.lat, e.lon));
  if (startsAt === null) return null;
  return {
    source: "musicbrainz",
    sourceId: e.gid,
    title: e.name,
    venue: e.venue ?? "",
    city: e.city ?? "",
    country: countryName(e.country),
    startsAt,
    ...when,
    url: `https://musicbrainz.org/event/${e.gid}`,
    lat: e.lat,
    lon: e.lon,
    lineup: e.lineup,
  };
}

async function syncMusicBrainz(): Promise<{ upcoming: number; past: number; dropped: number }> {
  const t = now();
  const soon = t - 2 * 86400;
  const upcoming = await mbdb.events(day(soon), day(t + 548 * 86400), undefined, true);
  await cancelImportedEvents(
    "musicbrainz",
    upcoming.filter((event) => event.cancelled).map((event) => event.gid)
  );
  const known = await db
    .select({ mbid: artists.mbid })
    .from(artists)
    .where(and(gt(artists.localListeners, 0), isNotNull(artists.mbid)))
    .orderBy(desc(artists.localListeners), asc(artists.id))
    .limit(10_000);
  const added = new Set<number>();
  const save = async (rows: typeof upcoming) => {
    const found = rows
      .filter((e) => !e.cancelled && e.lineup.length)
      .map(fromMb)
      .filter((e) => e !== null);
    for (let i = 0; i < found.length; i += 100) {
      for (const id of await upsertPage(found.slice(i, i + 100))) added.add(id);
    }
  };
  await save(upcoming);
  const seen = new Set<string>();
  const size = 2000;
  for (let offset = 0; offset < known.length; offset += size) {
    const rows = await mbdb.events(
      day(t - 365 * 86400),
      day(soon - 86400),
      known.slice(offset, offset + size).map((row) => row.mbid!)
    );
    const firstSeen = rows.filter((event) => {
      if (seen.has(event.gid)) return false;
      seen.add(event.gid);
      return true;
    });
    await save(firstSeen);
  }
  const listed = upcoming.filter((e) => e.lineup.length).map((e) => e.gid);
  const dropped = await dropGone("musicbrainz", soon, listed);
  want("artist", [...added]);
  return { upcoming: upcoming.length, past: seen.size, dropped };
}

const TM_KEY = process.env.TICKETMASTER_KEY || "";
type TmVenue = {
  name?: string;
  city?: { name?: string };
  country?: { countryCode?: string };
  location?: { latitude?: string; longitude?: string };
  timezone?: string;
};
type TmEvent = {
  id: string;
  name: string;
  url?: string;
  dates?: { start?: { localDate?: string; localTime?: string; dateTime?: string }; status?: { code?: string } };
  _embedded?: { venues?: TmVenue[]; attractions?: { name: string }[] };
};

/** How long, in seconds, all Ticketmaster requests should wait after this reply, or 0 to only back off this artist. */
function tmPause(res: Response | null): number {
  if (!res || res.status >= 500) return 300;
  if (res.status === 401 || res.status === 403) return 6 * 3600;
  if (res.status === 429) {
    const after = Number(res.headers.get("retry-after"));
    return Number.isFinite(after) && after > 0 ? Math.min(after, 3600) : 60;
  }
  return 0;
}

type TmFailure = { failed: true; pause: number };

const PAGE_CONCURRENCY = 4;

/** `complete` is false when its 1,000-event paging limit cut the list short. */
async function ticketmaster(
  name: string
): Promise<{ pages: Found[][]; cancelled: string[]; complete: boolean } | TmFailure> {
  const failed = (pause = 0): TmFailure => ({ failed: true, pause });
  const key = looseKey(name);
  const size = 100;
  const maxPages = 10;
  const t = now();
  const start = new Date(t * 1000).toISOString().slice(0, 19) + "Z";
  const end = new Date((t + 2 * 365 * 86400) * 1000).toISOString().slice(0, 19) + "Z";
  type TmPage = { found: Found[]; cancelled: string[]; totalPages: number };
  const load = async (page: number): Promise<TmPage | TmFailure> => {
    const q = new URLSearchParams({
      apikey: TM_KEY,
      keyword: name,
      classificationName: "music",
      size: String(size),
      sort: "date,asc",
      startDateTime: start,
      endDateTime: end,
      page: String(page),
    });
    const url = `https://app.ticketmaster.com/discovery/v2/events.json?${q}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (!res?.ok) return failed(tmPause(res));
    const body = (await res.json().catch(() => null)) as {
      _embedded?: { events?: TmEvent[] };
      page?: { totalPages?: number };
    } | null;
    // An unreadable or empty-bodied reply must not pass for a real "no events" answer.
    if (!body || !body.page) return failed();
    const totalPages = body.page.totalPages;
    if (typeof totalPages !== "number" || !Number.isFinite(totalPages)) return failed();
    const events = body._embedded?.events;
    if (events !== undefined && !Array.isArray(events)) return failed();
    if (!events?.length && totalPages > 0) return failed();
    const found: Found[] = [];
    const cancelled: string[] = [];
    for (const e of events ?? []) {
      if (!e?.id || !e.name) return failed();
      if (e.dates?.status?.code === "cancelled") {
        cancelled.push(e.id);
        continue;
      }
      const hit = tmFound(e, key);
      if (hit) found.push(hit);
    }
    return { found, cancelled, totalPages };
  };

  const first = await load(0);
  if ("failed" in first) return first;
  const pages: Found[][] = [first.found];
  const cancelled = first.cancelled;
  const last = Math.min(first.totalPages, maxPages);
  for (let start = 1; start < last; start += PAGE_CONCURRENCY) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(PAGE_CONCURRENCY, last - start) }, (_, i) => load(start + i))
    );
    for (const page of batch) {
      if ("failed" in page) return page;
      pages.push(page.found);
      cancelled.push(...page.cancelled);
    }
  }
  return { pages, cancelled, complete: first.totalPages <= maxPages };
}

function tmFound(e: TmEvent, key: string): Found | null {
  const acts = e._embedded?.attractions ?? [];
  const v = e._embedded?.venues?.[0];
  const start = e.dates?.start;
  if (!acts.some((a) => looseKey(a.name) === key)) return null;
  if (!start?.localDate) return null;
  const lat = Number(v?.location?.latitude);
  const lon = Number(v?.location?.longitude);
  const has = Number.isFinite(lat) && Number.isFinite(lon) && (lat || lon);
  const zone = validZone(v?.timezone) ?? (has ? zoneAt(lat, lon) : null);
  const when = starts(start.localDate, start.localTime, zone);
  if (start.dateTime) when.startsAt = Math.floor(Date.parse(start.dateTime) / 1000);
  const { startsAt } = when;
  if (startsAt === null || !Number.isFinite(startsAt)) return null;
  return {
    source: "ticketmaster",
    sourceId: e.id,
    title: e.name,
    venue: v?.name ?? "",
    city: v?.city?.name ?? "",
    country: countryName(v?.country?.countryCode),
    ...when,
    startsAt,
    url: e.url ?? "",
    lat: has ? lat : null,
    lon: has ? lon : null,
    lineup: acts.map((a) => ({ name: a.name })),
  };
}

/** Asks about the most played artist not asked about in three days, skipping ones whose last ask failed recently. */
async function ticketmasterTick() {
  if (await getJson<number>("tm-paused")) return;
  const asked = (await getJson<Record<string, number>>("tm-asked")) ?? {};
  const failing = (await getJson<Record<string, { until: number; n: number }>>("tm-failing")) ?? {};
  const t = now();
  const fresh = [
    ...Object.keys(asked).filter((k) => asked[k]! > t - 3 * 86400),
    ...Object.keys(failing).filter((k) => failing[k]!.until > t),
  ].map(Number);
  const plays = sql<number>`sum(${userArtists.plays})`;
  const [next] = await db
    .select({ id: artists.id, name: artists.name })
    .from(userArtists)
    .innerJoin(artists, eq(artists.id, userArtists.artistId))
    .where(fresh.length ? sql`${artists.id} NOT IN ${fresh}` : undefined)
    .groupBy(artists.id)
    .orderBy(desc(plays))
    .limit(1);
  if (!next) return;
  const found = await ticketmaster(next.name);
  if ("failed" in found) {
    if (found.pause) {
      await setJson("tm-paused", t, found.pause * 1000);
      if (found.pause >= 3600) log.warn("Ticketmaster refused requests; pausing", { seconds: found.pause });
      return;
    }
    const n = (failing[next.id]?.n ?? 0) + 1;
    const until = t + Math.min(3600 * 2 ** (n - 1), 3 * 86400);
    await setJson("tm-failing", { ...failing, [next.id]: { until, n } }, 4 * 86400_000);
    return;
  }
  if (failing[next.id]) {
    const { [next.id]: _, ...rest } = failing;
    await setJson("tm-failing", rest, 4 * 86400_000);
  }
  const added = new Set<number>();
  for (const page of found.pages) {
    for (const id of await upsertPage(page)) added.add(id);
  }
  await cancelImportedEvents("ticketmaster", found.cancelled);
  // A partial page set can't prove an event is gone; leave the stored ones alone until a complete sync.
  if (found.complete) {
    const theirs = await db
      .select({ id: events.id, sid: events.sourceId })
      .from(events)
      .innerJoin(eventArtists, eq(eventArtists.eventId, events.id))
      .where(and(eq(events.source, "ticketmaster"), eq(eventArtists.artistId, next.id), gte(events.startsAt, t)));
    const counts = await db
      .select({ eventId: eventArtists.eventId, n: sql<number>`count(*)::int` })
      .from(eventArtists)
      .where(
        inArray(
          eventArtists.eventId,
          theirs.map((r) => r.id)
        )
      )
      .groupBy(eventArtists.eventId);
    const shared = new Set(counts.filter((c) => c.n > 1).map((c) => c.eventId));
    const ids = new Set(found.pages.flatMap((page) => page.map((event) => event.sourceId)));
    const gone = theirs.filter((r) => !ids.has(r.sid ?? ""));
    const sharedGone = gone.filter((r) => shared.has(r.id)).map((r) => r.id);
    const soloGone = gone.filter((r) => !shared.has(r.id)).map((r) => r.id);
    await transact(async (tx) => {
      // A shared bill may have simply dropped this artist; keep the event and its attendance.
      if (sharedGone.length)
        await tx
          .delete(eventArtists)
          .where(and(inArray(eventArtists.eventId, sharedGone), eq(eventArtists.artistId, next.id)));
      if (soloGone.length) await tx.delete(events).where(inArray(events.id, soloGone));
    });
  }
  const kept = Object.fromEntries(Object.entries(asked).filter(([, at]) => at > t - 3 * 86400));
  await setJson("tm-asked", { ...kept, [next.id]: t }, 4 * 86400_000);
  want("artist", [...added]);
}

export function startEventSync() {
  const g = globalThis as { __spinEvents?: ReturnType<typeof setInterval>[] };
  for (const h of g.__spinEvents ?? []) clearInterval(h);
  const daily = async () => {
    if (!mbdb.mbdbOn || (await getJson<number>("events-mb-at"))) return;
    await exclusive("events-mb", 30 * 60_000, async () => {
      const r = await syncMusicBrainz();
      await setJson("events-mb-at", now(), 23 * 3600_000);
      log.info("synced MusicBrainz events", { ...r });
    });
  };
  const quiet = (e: unknown) => {
    log.error("event sync failed", { error: e });
    const isNetwork =
      e instanceof TypeError || (e instanceof Error && /fetch|network|aborted|timeout/i.test(e.message));
    if (!isNetwork) Sentry.captureException(e);
  };
  const runDaily = () => {
    daily().catch(quiet);
  };
  g.__spinEvents = [setInterval(runDaily, 15 * 60_000)];
  setTimeout(runDaily, 60_000);
  if (TM_KEY) {
    const tick = () => {
      exclusive("events-tm", 60_000, ticketmasterTick).catch(quiet);
    };
    g.__spinEvents.push(setInterval(tick, 20_000));
  }
}
