import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { artistIdByMbid, updateArtistMbid } from "../catalog/artist-mbid";
import { getOrCreateArtistTx } from "../catalog/repo";
import { db, transact, type Tx } from "../db/client";
import { artists, eventArtists, events, userArtists } from "../db/schema";
import { exclusive, getJson, setJson } from "../kv";
import * as mbdb from "../metadata/mbdb";
import { want } from "../metadata/wanted";
import { looseKey } from "../search/rank";
import { clean, now } from "../util";
import { validZone, wallTime } from "../time";
import { zoneAt } from "./time";
import * as Sentry from "@sentry/bun";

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

/** Returns the artists on the bill. */
async function upsert(e: Found): Promise<number[]> {
  return transact(async (tx) => {
    const row = {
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
    };
    const [{ id }] = await tx
      .insert(events)
      .values({ ...row, source: e.source, sourceId: e.sourceId, createdAt: now() })
      .onConflictDoUpdate({ target: [events.source, events.sourceId], set: row })
      .returning({ id: events.id });
    await tx.delete(eventArtists).where(eq(eventArtists.eventId, id));
    const ids: number[] = [];
    for (const a of e.lineup.slice(0, 30)) {
      const artistId = await actTx(tx, a);
      if (ids.includes(artistId)) continue;
      ids.push(artistId);
      await tx
        .insert(eventArtists)
        .values({ eventId: id, artistId, position: ids.length - 1 })
        .onConflictDoNothing();
    }
    return ids;
  });
}

/** Drops events starting after `from` that the source no longer lists. */
async function dropGone(source: Found["source"], from: number, kept: string[]) {
  const listed = await db
    .select({ id: events.id, sid: events.sourceId })
    .from(events)
    .where(and(eq(events.source, source), gte(events.startsAt, from)));
  const keep = new Set(kept);
  const drop = listed.filter((g) => !keep.has(g.sid ?? "")).map((g) => g.id);
  for (let i = 0; i < drop.length; i += 500) {
    await db.delete(events).where(inArray(events.id, drop.slice(i, i + 500)));
  }
  return drop.length;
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
  const upcoming = await mbdb.events(day(soon), day(t + 548 * 86400));
  // the past year only for artists we know, so the catalogue doesn't fill with strangers
  const knownRows = await db.select({ mbid: artists.mbid }).from(artists).where(sql`${artists.mbid} IS NOT NULL`);
  const known = knownRows.map((r) => r.mbid!);
  const past = known.length ? await mbdb.events(day(t - 365 * 86400), day(soon - 86400), known) : [];
  const added: number[] = [];
  for (const e of [...upcoming, ...past]) {
    const found = e.lineup.length ? fromMb(e) : null;
    if (found) added.push(...(await upsert(found)));
  }
  const listed = upcoming.filter((e) => e.lineup.length).map((e) => e.gid);
  const dropped = await dropGone("musicbrainz", soon, listed);
  want("artist", [...new Set(added)]);
  return { upcoming: upcoming.length, past: past.length, dropped };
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

/** `complete` is false when its 1,000-event paging limit cut the list short. */
async function ticketmaster(name: string): Promise<{ events: Found[]; complete: boolean } | TmFailure> {
  const failed = (pause = 0): TmFailure => ({ failed: true, pause });
  const key = looseKey(name);
  const size = 100;
  const maxPages = 10;
  const t = now();
  const start = new Date(t * 1000).toISOString().slice(0, 19) + "Z";
  const end = new Date((t + 2 * 365 * 86400) * 1000).toISOString().slice(0, 19) + "Z";
  const out: Found[] = [];
  for (let page = 0; ; page++) {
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
    if (!body || !body.page || !Number.isFinite(body.page.totalPages)) return failed();
    const events = body._embedded?.events;
    if (events !== undefined && !Array.isArray(events)) return failed();
    if (!events?.length && body.page!.totalPages! > 0) return failed();
    for (const e of events ?? []) {
      if (!e?.id || !e.name) return failed();
      const found = tmFound(e, key);
      if (found) out.push(found);
    }
    const total = body.page.totalPages!;
    if (page + 1 >= total) return { events: out, complete: true };
    if (page + 1 >= maxPages) return { events: out, complete: false };
  }
}

function tmFound(e: TmEvent, key: string): Found | null {
  const acts = e._embedded?.attractions ?? [];
  const v = e._embedded?.venues?.[0];
  const start = e.dates?.start;
  if (!acts.some((a) => looseKey(a.name) === key)) return null;
  if (e.dates?.status?.code === "cancelled" || !start?.localDate) return null;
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
      if (found.pause >= 3600) console.error(`events: ticketmaster refused, pausing ${found.pause}s`);
      return;
    }
    const n = (failing[next.id]?.n ?? 0) + 1;
    const live = Object.fromEntries(Object.entries(failing).filter(([, f]) => f.until > t));
    const until = t + Math.min(3600 * 2 ** (n - 1), 3 * 86400);
    await setJson("tm-failing", { ...live, [next.id]: { until, n } }, 4 * 86400_000);
    return;
  }
  if (failing[next.id]) {
    const { [next.id]: _, ...rest } = failing;
    await setJson("tm-failing", rest, 4 * 86400_000);
  }
  const added: number[] = [];
  for (const e of found.events) added.push(...(await upsert(e)));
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
    const ids = new Set(found.events.map((f) => f.sourceId));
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
  want("artist", [...new Set(added)]);
}

export function startEventSync() {
  const g = globalThis as { __spinEvents?: ReturnType<typeof setInterval>[] };
  for (const h of g.__spinEvents ?? []) clearInterval(h);
  const daily = async () => {
    if (!mbdb.mbdbOn || (await getJson<number>("events-mb-at"))) return;
    await exclusive("events-mb", 30 * 60_000, async () => {
      const r = await syncMusicBrainz();
      await setJson("events-mb-at", now(), 23 * 3600_000);
      console.log("events: musicbrainz", JSON.stringify(r));
    });
  };
  const quiet = (e: unknown) => {
    console.error("events:", e);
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
