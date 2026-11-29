import tzLookup from "@photostructure/tz-lookup";

export function validZone(zone: unknown): string | null {
  if (typeof zone !== "string" || !zone || zone.length > 64) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

export function zoneAt(lat: number | null, lon: number | null): string | null {
  if (lat === null || lon === null) return null;
  try {
    return tzLookup(lat, lon);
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

/** Unix seconds for a wall-clock "YYYY-MM-DD" and "HH:MM" in `zone` (UTC when null); null if unparseable. */
export function wallTime(date: string, time: string, zone: string | null): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const hm = /^(\d{1,2}):(\d{2})/.exec(time);
  if (!m || !hm) return null;
  const naive = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +hm[1]!, +hm[2]!);
  if (!Number.isFinite(naive)) return null;
  if (!zone) return naive / 1000;
  // the offset at the guess can differ from the offset at the answer across a DST change
  let at = naive - offsetMs(naive, zone);
  at = naive - offsetMs(at, zone);
  return Math.floor(at / 1000);
}
