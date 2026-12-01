import { and, asc, count, desc, eq, gte, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { getOrCreateArtistIdsTx } from "../catalog/repo";
import { db, transact, type Tx } from "../db/client";
import { matches } from "../db/dialect";
import { eventArtists, eventAttendance, events, shouts, userArtists, users } from "../db/schema";
import { publicCols } from "../users/repo";
import { withCosmetics } from "../users/appearance";
import { like, now } from "../util";
import { canSuggestEventPlace, type Attendance, type EventPlace, type EventSummary } from "../../shared/events";
import type { PublicUser } from "../../shared/users";
import { eventLineups } from "./lineup";
import { changedEvent, eventNoticeFields, storeEventNotice } from "./notifications";
import { publishNotice } from "../notifications/repo";

/** Every field narrows the list. */
export type Filter = {
  id?: number;
  before?: number;
  from?: number;
  text?: string;
  attendee?: number;
  /** Events with one of this user's 50 most played artists on the bill. */
  fanOf?: number;
  /** With `fanOf`, these artists count as favourites too. */
  alsoFanOf?: number[];
  near?: { lat: number; lon: number; km: number };
  country?: string;
  city?: string;
};

function nearby(lat: number, lon: number, km: number): SQL[] {
  const dLat = km / 111;
  const dLon = km / (111 * Math.max(0.1, Math.cos((lat * Math.PI) / 180)));
  const [west, east] = [lon - dLon, lon + dLon];
  // a box past ±180 wraps around to the other side of the antimeridian
  let lonBox: SQL;
  if (west < -180) lonBox = sql`(${events.lon} >= ${west + 360} OR ${events.lon} <= ${east})`;
  else if (east > 180) lonBox = sql`(${events.lon} >= ${west} OR ${events.lon} <= ${east - 360})`;
  else lonBox = sql`${events.lon} BETWEEN ${west} AND ${east}`;
  // a cheap bounding box first, then the great-circle distance
  return [
    sql`${events.lat} BETWEEN ${lat - dLat} AND ${lat + dLat}`,
    ...(dLon < 180 ? [lonBox] : []),
    sql`6371 * 2 * asin(sqrt(power(sin(radians(${events.lat} - ${lat}) / 2), 2)
      + cos(radians(${lat})) * cos(radians(${events.lat})) * power(sin(radians(${events.lon} - ${lon}) / 2), 2))) <= ${km}`,
  ];
}

function matching(f: Filter): SQL | undefined {
  const c: SQL[] = [];
  if (f.id !== undefined) c.push(eq(events.id, f.id));
  if (f.before !== undefined) c.push(lt(events.startsAt, f.before));
  if (f.from !== undefined) c.push(gte(events.startsAt, f.from));
  if (f.text) {
    const pattern = like(f.text);
    const cols = [events.city, events.country, events.venue, events.title];
    const any = or(...cols.map((col) => matches(col, pattern)));
    if (any) c.push(any);
  }
  if (f.attendee !== undefined) {
    const attending = db
      .select({ id: eventAttendance.eventId })
      .from(eventAttendance)
      .where(eq(eventAttendance.userId, f.attendee));
    c.push(inArray(events.id, attending));
  }
  if (f.fanOf !== undefined) {
    const favourites = db
      .select({ id: userArtists.artistId })
      .from(userArtists)
      .where(eq(userArtists.userId, f.fanOf))
      .orderBy(desc(userArtists.plays))
      .limit(50);
    const extra = f.alsoFanOf?.length ? inArray(eventArtists.artistId, f.alsoFanOf) : undefined;
    const billed = db
      .select({ id: eventArtists.eventId })
      .from(eventArtists)
      .where(or(inArray(eventArtists.artistId, favourites), extra));
    c.push(inArray(events.id, billed));
  }
  if (f.near) c.push(...nearby(f.near.lat, f.near.lon, f.near.km));
  if (f.country) c.push(sql`lower(${events.country}) = ${f.country.toLowerCase()}`);
  if (f.city) c.push(sql`lower(${events.city}) = ${f.city.toLowerCase()}`);
  return and(...c);
}

export async function listEvents(
  f: Filter,
  viewerId: number | undefined,
  order: "asc" | "desc",
  limit: number,
  offset = 0
): Promise<EventSummary[]> {
  const rows = await db
    .select({
      id: events.id,
      title: events.title,
      venue: events.venue,
      city: events.city,
      country: events.country,
      startsAt: events.startsAt,
      timezone: events.timezone,
      timeKnown: events.timeKnown,
      creator: users.username,
      source: events.source,
    })
    .from(events)
    .leftJoin(users, eq(users.id, events.creatorId))
    .where(matching(f))
    .orderBy(...(order === "asc" ? [asc(events.startsAt), asc(events.id)] : [desc(events.startsAt), desc(events.id)]))
    .limit(limit)
    .offset(offset);
  if (!rows.length) return [];

  const eventIds = rows.map((event) => event.id);
  const [artistsByEvent, attendance] = await Promise.all([
    eventLineups(eventIds),
    db
      .select({
        eventId: eventAttendance.eventId,
        going: sql`count(*) filter (where ${eventAttendance.status} = 'going')`.mapWith(Number),
        interested: sql`count(*) filter (where ${eventAttendance.status} = 'interested')`.mapWith(Number),
        status: sql<Attendance | null>`max(${eventAttendance.status}) filter (where ${eventAttendance.userId} = ${viewerId ?? null})`,
      })
      .from(eventAttendance)
      .where(inArray(eventAttendance.eventId, eventIds))
      .groupBy(eventAttendance.eventId),
  ]);

  const attendanceByEvent = new Map(attendance.map((row) => [row.eventId, row]));
  return rows.map((event) => {
    const summary = attendanceByEvent.get(event.id);
    return {
      ...event,
      going: summary?.going ?? 0,
      interested: summary?.interested ?? 0,
      status: summary?.status ?? null,
      artists: artistsByEvent.get(event.id) ?? [],
    };
  });
}

export const countEvents = async (f: Filter): Promise<number> => {
  const [row] = await db.select({ c: count() }).from(events).where(matching(f));
  return row?.c ?? 0;
};

export async function eventDetails(id: number) {
  const [row] = await db
    .select({ description: events.description, url: events.url })
    .from(events)
    .where(eq(events.id, id));
  return row ?? null;
}

/** One round trip for every candidate, so a near search cannot scan the table once per fallback. */
export async function countEventsMany(filters: Filter[]): Promise<number[]> {
  if (!filters.length) return [];
  const parts = filters.map(
    (f, index) => sql`select ${index} as idx, count(*)::int as c from ${events} where ${matching(f) ?? sql`true`}`
  );
  const rows = await db.execute<{ idx: number; c: number }>(sql.join(parts, sql` union all `));
  const counts = new Array<number>(filters.length).fill(0);
  for (const row of rows) counts[Number(row.idx)] = Number(row.c);
  return counts;
}

/** The latest 40 people who gave this answer. */
export const attendees = async (eventId: number, status: Attendance): Promise<PublicUser[]> =>
  withCosmetics(
    await db
      .select(publicCols)
      .from(eventAttendance)
      .innerJoin(users, eq(users.id, eventAttendance.userId))
      .where(and(eq(eventAttendance.eventId, eventId), eq(eventAttendance.status, status), eq(users.banned, false)))
      .orderBy(desc(eventAttendance.createdAt))
      .limit(40)
  );

type NewEvent = {
  title: string;
  venue: string;
  city: string;
  country: string;
  startsAt: number;
  timezone: string;
  description: string;
  url: string;
};

async function setLineupTx(tx: Tx, eventId: number, artistNames: string[]): Promise<void> {
  const artistIds = await getOrCreateArtistIdsTx(tx, artistNames);
  if (!artistIds.length) return;
  await tx
    .insert(eventArtists)
    .values(artistIds.map((artistId, position) => ({ eventId, artistId, position })))
    .onConflictDoNothing();
}

export async function createEvent(e: NewEvent, artistNames: string[], creatorId: number): Promise<number> {
  return transact(async (tx) => {
    const [row] = await tx
      .insert(events)
      .values({ ...e, creatorId, createdAt: now() })
      .returning({ id: events.id });
    const id = row!.id;
    await setLineupTx(tx, id, artistNames);
    await tx.insert(eventAttendance).values({ eventId: id, userId: creatorId, status: "going", createdAt: now() });
    return id;
  });
}

/** Replaces the editable fields and the line-up. Attendance and discussions stay as they are. */
export async function updateEvent(id: number, e: NewEvent, artistNames: string[], creatorId: number): Promise<boolean> {
  const notices = await transact(async (tx) => {
    const [before] = await tx
      .select(eventNoticeFields)
      .from(events)
      .where(and(eq(events.id, id), eq(events.creatorId, creatorId)))
      .for("update");
    if (!before) return null;
    await tx.update(events).set(e).where(eq(events.id, id));
    await tx.delete(eventArtists).where(eq(eventArtists.eventId, id));
    await setLineupTx(tx, id, artistNames);
    const change = changedEvent(before, { ...e, timeKnown: before.timeKnown });
    return change ? storeEventNotice(tx, change, creatorId) : [];
  });
  notices?.forEach(publishNotice);
  return notices !== null;
}

export async function deleteEventTx(tx: Tx, id: number, creatorId?: number): Promise<boolean> {
  const [deleted] = await tx
    .delete(events)
    .where(and(eq(events.id, id), creatorId === undefined ? undefined : eq(events.creatorId, creatorId)))
    .returning({ id: events.id });
  if (!deleted && creatorId !== undefined) return false;

  await tx.delete(shouts).where(and(eq(shouts.targetType, "event"), eq(shouts.targetId, id)));
  return !!deleted;
}

export async function deleteOwnEvent(id: number, creatorId: number): Promise<boolean> {
  const notices = await transact(async (tx) => {
    const [event] = await tx
      .select({ title: events.title })
      .from(events)
      .where(and(eq(events.id, id), eq(events.creatorId, creatorId)))
      .for("update");
    if (!event) return null;
    const added = await storeEventNotice(tx, { eventId: id, title: event.title, cancelled: true }, creatorId);
    await deleteEventTx(tx, id, creatorId);
    return added;
  });
  notices?.forEach(publishNotice);
  return notices !== null;
}

/** Null withdraws the answer. */
export async function setAttendance(eventId: number, userId: number, status: Attendance | null): Promise<void> {
  if (!status) {
    await db
      .delete(eventAttendance)
      .where(and(eq(eventAttendance.eventId, eventId), eq(eventAttendance.userId, userId)));
    return;
  }
  const createdAt = now();
  await db
    .insert(eventAttendance)
    .values({ eventId, userId, status, createdAt })
    .onConflictDoUpdate({ target: [eventAttendance.eventId, eventAttendance.userId], set: { status, createdAt } });
}

type PlaceField = "venue" | "city" | "country";
type IndexedPlace = { row: EventPlace; name: string };
type PlaceIndex = Map<string, IndexedPlace[]>;
type PlaceSnapshot = { rows: EventPlace[]; index?: PlaceIndex };

const placeFreshMs = 30 * 60_000;
const placeMaxAgeMs = 24 * 60 * 60_000;
const placeCache = new Map<PlaceField, PlaceSnapshot & { loadedAt: number }>();
const placeRefreshes = new Map<PlaceField, Promise<PlaceSnapshot>>();

async function loadPlaces(field: PlaceField): Promise<EventPlace[]> {
  const col = events[field];
  const n = sql<number>`count(*)::int`;
  const nonempty = sql`${col} <> ''`;
  if (field === "country") {
    return db.select({ name: col, count: n }).from(events).where(nonempty).groupBy(col).orderBy(desc(n), asc(col));
  }
  const location = field === "venue" ? [events.city, events.country] : [events.country];
  return db
    .select({ name: col, count: n, ...(field === "venue" && { city: events.city }), country: events.country })
    .from(events)
    .where(nonempty)
    .groupBy(col, ...location)
    .orderBy(desc(n), asc(col), ...location.map((column) => asc(column)));
}

function indexPlaces(rows: EventPlace[]): PlaceIndex {
  const index: PlaceIndex = new Map();
  for (const row of rows) {
    const place = { row, name: row.name.toLowerCase() };
    for (let i = 0; i + 3 <= place.name.length; i++) {
      const gram = place.name.slice(i, i + 3);
      const matches = index.get(gram);
      if (!matches) index.set(gram, [place]);
      else if (matches.at(-1) !== place) matches.push(place);
    }
  }
  return index;
}

function refreshPlaces(field: PlaceField): Promise<PlaceSnapshot> {
  const pending = placeRefreshes.get(field);
  if (pending) return pending;

  const refresh = loadPlaces(field)
    .then((rows) => {
      const snapshot = { rows, index: field === "country" ? undefined : indexPlaces(rows), loadedAt: Date.now() };
      placeCache.set(field, snapshot);
      return snapshot;
    })
    .finally(() => placeRefreshes.delete(field));
  placeRefreshes.set(field, refresh);
  return refresh;
}

/** Places change slowly: after half an hour, serve the old list while one refresh runs behind it. */
function cachedPlaces(field: PlaceField): Promise<PlaceSnapshot> {
  const cached = placeCache.get(field);
  if (!cached) return refreshPlaces(field);
  const age = Date.now() - cached.loadedAt;
  if (age < placeFreshMs) return Promise.resolve(cached);
  if (age >= placeMaxAgeMs) return refreshPlaces(field);
  void refreshPlaces(field).catch(() => {});
  return Promise.resolve(cached);
}

/** Suggestions by event count. Countries come all at once (there are few). */
export async function places(field: PlaceField, q: string): Promise<EventPlace[]> {
  if (field !== "country" && !canSuggestEventPlace(q)) return [];
  const { rows, index } = await cachedPlaces(field);
  if (!index) return rows;

  const query = q.toLowerCase();
  // The smallest bucket is already in result order; verify the full substring within it.
  let candidates = index.get(query.slice(0, 3));
  if (!candidates) return [];
  for (let i = 1; i + 3 <= query.length; i++) {
    const matches = index.get(query.slice(i, i + 3));
    if (!matches) return [];
    if (matches.length < candidates.length) candidates = matches;
  }
  const items: EventPlace[] = [];
  for (const { row, name } of candidates) {
    if (!name.includes(query)) continue;
    items.push(row);
    if (items.length === 8) break;
  }
  return items;
}
