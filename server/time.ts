import { sql } from "drizzle-orm";
import { db } from "./db/client";
export function validZone(zone: unknown): string | null {
  if (typeof zone !== "string" || !zone || zone.length > 64) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

function offsetMs(at: number, zone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(at);
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second")) - (at - (at % 1000));
}

/** Unix seconds for a wall-clock "YYYY-MM-DD" and "HH:MM[:SS]" in `zone`; null if invalid or nonexistent. */
export function wallTime(date: string, time: string, zone: string | null): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const hms = /^(\d{1,2}):(\d{2})(?::([0-5]\d))?$/.exec(time);
  if (!m || !hms || +hms[1]! > 23 || +hms[2]! > 59) return null;
  const naive = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +hms[1]!, +hms[2]!, Number(hms[3] ?? 0));
  // Date.UTC rolls February 31 over into March
  if (!Number.isFinite(naive) || new Date(naive).toISOString().slice(0, 10) !== date) return null;
  if (!zone) return naive / 1000;
  // the offset at the guess can differ from the offset at the answer across a DST change
  const guess = naive - offsetMs(naive, zone);
  const at = naive - offsetMs(guess, zone);
  return at + offsetMs(at, zone) === naive ? at / 1000 : null;
}

/** The listener's clock: an IANA zone when the browser names one, else the offset it reports today. */
export type Zone = { name: string | null; minutes: number };

export function zoneFrom(q: URLSearchParams): Zone {
  const minutes = Math.max(-900, Math.min(900, Math.round(Number(q.get("tz")) || 0)));
  return { name: validZone(q.get("zone")), minutes };
}

/** The calendar day `at` falls on in the zone, as a Date whose UTC fields hold it. */
export function localDay(z: Zone, at = Math.floor(Date.now() / 1000)): Date {
  if (!z.name) return new Date((at + z.minutes * 60) * 1000);
  const ymd = new Intl.DateTimeFormat("en-CA", {
    timeZone: z.name,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at * 1000);
  return new Date(`${ymd}T00:00:00Z`);
}

/** When the day y-m-d starts in the zone; the fields may overflow, as with Date.UTC. */
export function midnight(z: Zone, y: number, m: number, d: number): number {
  const day = Date.UTC(y, m, d) / 1000;
  if (!z.name) return day - z.minutes * 60;
  return wallTime(new Date(day * 1000).toISOString().slice(0, 10), "00:00", z.name) ?? day;
}

// Postgres's tzdata can lack legacy aliases that ICU accepts, such as Asia/Calcutta
let pgZones: Promise<Set<string>> | undefined;
const knownToPostgres = () =>
  (pgZones ??= db
    .execute<{ name: string }>(sql`SELECT name FROM pg_timezone_names`)
    .then((rows) => new Set(rows.map((r) => r.name)))
    .catch((e) => {
      pgZones = undefined;
      throw e;
    }));

/** What time buckets need: the zone's name, so each date gets its own offset, or a fixed offset in seconds. */
export async function clockOf(z: Zone): Promise<string | number> {
  return z.name && (await knownToPostgres()).has(z.name) ? z.name : z.minutes * 60;
}
