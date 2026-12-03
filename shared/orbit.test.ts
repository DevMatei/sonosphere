import { expect, test } from "bun:test";
import type { ListeningStats, Report } from "./listening";
import { orbitOf } from "./orbit";

const DAY = 86400;
const start = Date.UTC(2026, 0, 1) / 1000;

function report(over: Partial<Report> = {}): Report {
  return {
    type: "year",
    offset: 0,
    start,
    end: start + 365 * DAY,
    totals: { playcount: 1000, listeners: 1, artists: 100, albums: 80, tracks: 400 },
    previous: { playcount: 0, listeners: 0, artists: 0, albums: 0, tracks: 0 },
    listeningSeconds: 3600 * 50,
    buckets: Array.from({ length: 12 }, (_, i) => ({ key: String(i), label: String(i), count: i === 5 ? 300 : 50 })),
    clock: [
      { hour: 19, count: 600 },
      { hour: 9, count: 400 },
    ],
    topArtists: [{ id: 1, name: "Ada", image: null, playcount: 100, listeners: 1 }],
    topAlbums: [],
    topTracks: [
      {
        id: 1,
        title: "Song",
        duration: 200,
        artist: "Ada",
        album: null,
        image: null,
        playcount: 20,
        loved: 0,
        listeners: 1,
      },
    ],
    newArtists: { count: 10, items: [] },
    tags: [],
    ...over,
  };
}

const stats: ListeningStats = {
  year: 2026,
  firstYear: 2020,
  today: "2026-12-31",
  days: [
    { date: "2026-01-02", count: 5 },
    { date: "2026-01-03", count: 9 },
  ],
  activeDays: 200,
  longestStreak: { days: 12, end: "2026-03-01" },
  currentStreak: 0,
  topShare: 0,
};
const later = (start + 365 * DAY) * 1000;

test("the orbit picks peaks and converts listening time to minutes", () => {
  const o = orbitOf(report(), stats, later);
  expect(o.minutes).toBe(3000);
  expect(o.peakMonth).toBe(5);
  expect(o.peakHour).toBe(19);
  expect(o.peakWeekday).toBe(6);
  expect(o.longestStreak).toBe(2);
  expect(o.activeDays).toBe(2);
  expect(o.status).toBe("wideOrbit");
});

test("one dominant artist makes a single star", () => {
  const r = report({ topArtists: [{ id: 1, name: "Ada", image: null, playcount: 400, listeners: 1 }] });
  expect(orbitOf(r, stats, later).status).toBe("singleStar");
});

test("late night listening, new artists, repeats and daily plays each get their own status", () => {
  expect(orbitOf(report({ clock: [{ hour: 1, count: 900 }] }), stats, later).status).toBe("nightSide");
  expect(orbitOf(report({ newArtists: { count: 80, items: [] } }), stats, later).status).toBe("explorer");
  const repeat = report({
    topTracks: [
      {
        id: 1,
        title: "Song",
        duration: 200,
        artist: "Ada",
        album: null,
        image: null,
        playcount: 150,
        loved: 0,
        listeners: 1,
      },
    ],
  });
  expect(orbitOf(repeat, stats, later).status).toBe("onRepeat");
  const daily = Array.from({ length: 360 }, (_, i) => ({
    date: new Date((start + i * DAY) * 1000).toISOString().slice(0, 10),
    count: 1,
  }));
  expect(orbitOf(report(), { ...stats, days: daily }, later).status).toBe("dailyRotation");
});

test("daily rotation only counts the days of the year so far", () => {
  const midYear = (start + 100 * DAY) * 1000;
  const days = Array.from({ length: 95 }, (_, i) => ({
    date: new Date((start + i * DAY) * 1000).toISOString().slice(0, 10),
    count: 1,
  }));
  expect(orbitOf(report(), { ...stats, days }, midYear).status).toBe("dailyRotation");
});

test("streaks and active days only count this year", () => {
  const days = [
    { date: "2025-12-29", count: 3 },
    { date: "2025-12-30", count: 3 },
    { date: "2025-12-31", count: 3 },
    { date: "2026-01-01", count: 1 },
    { date: "2026-03-10", count: 1 },
    { date: "2026-03-11", count: 2 },
    { date: "2026-03-12", count: 0 },
    { date: "2026-03-13", count: 4 },
  ];
  const o = orbitOf(report(), { ...stats, days }, later);
  expect(o.activeDays).toBe(4);
  expect(o.longestStreak).toBe(2);
  expect(o.streakEnd).toBe("2026-03-11");
});
