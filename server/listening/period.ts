import { now } from "../util";

/** An end time this far out means "no end". */
export const FOREVER = 4102444800;
const PERIODS: Record<string, number> = { "7day": 7, "1month": 30, "3month": 90, "6month": 180, "12month": 365 };

/** [from, to] in Unix seconds: explicit `from`/`to` win, otherwise `period` (default all time). */
export function range(q: URLSearchParams): [number, number] {
  const from = Number(q.get("from"));
  const to = Number(q.get("to"));
  if (from || to) return [from || 0, to || FOREVER];
  const days = PERIODS[q.get("period") || "overall"];
  return [days ? now() - days * 86400 : 0, FOREVER];
}

// For listeners who hide recent plays: a request may only see coarsened whole days, and never less than a week.
const DAY = 86_400;
const MIN_WINDOW = 7 * DAY;
export function coarse([from, to]: [number, number]): [number, number] {
  const end = to === FOREVER ? to : Math.floor(to / DAY) * DAY;
  let start = Math.floor(from / DAY) * DAY;
  if (end !== FOREVER && end - start < MIN_WINDOW) start = end - MIN_WINDOW;
  return [Math.max(0, start), end];
}
