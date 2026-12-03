import type { ListeningStats, Report, TopAlbum, TopArtist, TopTrack } from "./listening";

export const ORBIT_STATUSES = [
  "singleStar",
  "nightSide",
  "explorer",
  "onRepeat",
  "dailyRotation",
  "wideOrbit",
] as const;
export type OrbitStatus = (typeof ORBIT_STATUSES)[number];

export type Orbit = {
  plays: number;
  minutes: number;
  artists: number;
  tracks: number;
  albums: number;
  newArtists: number;
  topArtists: TopArtist[];
  topTracks: TopTrack[];
  topAlbum: TopAlbum | null;
  topShare: number;
  months: number[];
  peakMonth: number;
  hours: number[];
  peakHour: number;
  nightShare: number;
  peakWeekday: number;
  activeDays: number;
  longestStreak: number;
  streakEnd: string | null;
  calendar: { date: string; count: number }[];
  status: OrbitStatus;
};

const NIGHT = new Set([22, 23, 0, 1, 2, 3, 4]);
const DAY_MS = 86_400_000;

// the stats days can reach past this year, so the streak is counted again inside it
function yearDays(days: { date: string; count: number }[], year: number) {
  const inYear = days
    .filter((d) => d.count > 0 && d.date.startsWith(`${year}-`))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  let best = 0;
  let end: string | null = null;
  let run = 0;
  let prev = 0;
  for (const d of inYear) {
    const at = Date.parse(`${d.date}T00:00:00Z`);
    run = at - prev === DAY_MS ? run + 1 : 1;
    prev = at;
    if (run > best) {
      best = run;
      end = d.date;
    }
  }
  return { calendar: inYear, active: inYear.length, streak: best, end };
}
const peak = (values: number[]) => values.reduce((best, v, i) => (v > values[best]! ? i : best), 0);

export function orbitOf(report: Report, stats: ListeningStats, now = Date.now()): Orbit {
  const plays = report.totals.playcount;
  const year = new Date((report.start + 43_200) * 1000).getUTCFullYear();
  const days = yearDays(stats.days, year);
  const hours = Array.from({ length: 24 }, (_, h) => report.clock.find((c) => c.hour === h)?.count ?? 0);
  const weekdays = Array.from({ length: 7 }, () => 0);
  for (const day of stats.days) weekdays[new Date(`${day.date}T00:00:00Z`).getUTCDay()]! += day.count;
  const months = report.buckets.map((b) => b.count);
  const top = report.topArtists[0];
  const share = (part: number) => (plays ? part / plays : 0);
  const topShare = share(top?.playcount ?? 0);
  const nightShare = share(hours.reduce((sum, c, h) => (NIGHT.has(h) ? sum + c : sum), 0));
  const newShare = report.totals.artists ? report.newArtists.count / report.totals.artists : 0;
  const repeatShare = share(report.topTracks.slice(0, 5).reduce((sum, t) => sum + t.playcount, 0));
  const elapsed = Math.max(1, Math.round((Math.min(now / 1000, report.end) - report.start) / 86400));
  const activeShare = days.active / elapsed;
  const status: OrbitStatus =
    topShare >= 0.3
      ? "singleStar"
      : nightShare >= 0.35
        ? "nightSide"
        : newShare >= 0.6
          ? "explorer"
          : repeatShare >= 0.12
            ? "onRepeat"
            : activeShare >= 0.9
              ? "dailyRotation"
              : "wideOrbit";
  return {
    plays,
    minutes: Math.round(report.listeningSeconds / 60),
    artists: report.totals.artists,
    tracks: report.totals.tracks,
    albums: report.totals.albums,
    newArtists: report.newArtists.count,
    topArtists: report.topArtists.slice(0, 10),
    topTracks: report.topTracks.slice(0, 5),
    topAlbum: report.topAlbums[0] ?? null,
    topShare,
    months,
    peakMonth: peak(months),
    hours,
    peakHour: peak(hours),
    nightShare,
    peakWeekday: peak(weekdays),
    activeDays: days.active,
    longestStreak: days.streak,
    streakEnd: days.end,
    calendar: days.calendar,
    status,
  };
}

export type OrbitExtras = {
  firstTrack: { title: string; artist: string; image: string | null; playedAt: number } | null;
  topPercent: number | null;
  twin: { username: string; image: string | null; match: number; shared: string[] } | null;
};
