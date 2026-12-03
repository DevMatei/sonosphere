import { format, type Entry, type Locale, type Params } from "../../shared/i18n/core";
import type { Orbit, OrbitCard, OrbitExtras } from "../../shared/orbit";
import type { StoryJob } from "./story-card";

export type StoryWords = Record<string, Entry>;

// image fields hold image ids here, the route swaps them for the picture bytes
export function storyJob(
  card: OrbitCard,
  o: Orbit,
  extras: OrbitExtras,
  opts: { locale: Locale; words: StoryWords; name: string; year: number }
): StoryJob | null {
  const { locale, words, year } = opts;
  const w = (key: string, params?: Params) => format(locale, words[key] ?? key, params);
  const num = (n: number) => new Intl.NumberFormat(locale).format(n);
  const pct = (n: number) => new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }).format(n);
  const month = (m: number) =>
    new Date(Date.UTC(year, m, 1)).toLocaleDateString(locale, { month: "long", timeZone: "UTC" });
  const hour = (h: number) =>
    new Date(Date.UTC(2000, 0, 1, h)).toLocaleTimeString(locale, { hour: "numeric", timeZone: "UTC" });
  const weekday = (d: number) =>
    new Date(Date.UTC(2023, 0, 1 + d)).toLocaleDateString(locale, { weekday: "long", timeZone: "UTC" });
  const base = { brand: w("orbitTitle", { year }), footer: `@${opts.name} · sonosphere.fm` };
  const top = o.topArtists[0];
  const plays = (count: number) => w("orbitPlaysCount", { count, n: num(count) });

  switch (card) {
    case "minutes":
      return {
        ...base,
        theme: "blue",
        label: w("orbitMinutes"),
        title: num(o.minutes),
        sub: w("orbitMinutesSub", { count: Math.floor(o.minutes / 1440) }),
      };
    case "artist": {
      if (!top) return null;
      const meta = w("orbitArtistMeta", { plays: num(top.playcount), share: pct(o.topShare) });
      const rank = extras.topPercent ? ` · ${w("orbitTopPercent", { pct: extras.topPercent })}` : "";
      return { ...base, theme: "ink", label: w("orbitTopArtist"), title: top.name, sub: meta + rank, image: top.image };
    }
    case "artists":
      if (!top) return null;
      return {
        ...base,
        theme: "sun",
        label: w("orbitTopArtists"),
        title: top.name,
        rows: o.topArtists.map((a) => ({ title: a.name, sub: plays(a.playcount), image: a.image })),
      };
    case "tracks": {
      const first = o.topTracks[0];
      if (!first) return null;
      return {
        ...base,
        theme: "blue",
        label: w("orbitTopTracks"),
        title: first.title,
        rows: o.topTracks.map((t) => ({ title: t.title, sub: `${t.artist} · ${plays(t.playcount)}`, image: t.image })),
      };
    }
    case "month":
      return {
        ...base,
        theme: "paper",
        label: w("orbitBiggestMonth"),
        title: month(o.peakMonth),
        sub: plays(o.months[o.peakMonth] ?? 0),
        bars: {
          values: o.months,
          peak: o.peakMonth,
          ticks: [0, 3, 6, 9, 11].map((m) =>
            new Date(Date.UTC(year, m, 1)).toLocaleDateString(locale, { month: "short", timeZone: "UTC" })
          ),
        },
      };
    case "clock":
      return {
        ...base,
        theme: "solar",
        label: w("orbitPeakHour"),
        title: hour(o.peakHour),
        sub: w("orbitPeakDay", { day: weekday(o.peakWeekday) }),
        bars: { values: o.hours, peak: o.peakHour, ticks: [0, 6, 12, 18, 23].map(hour) },
      };
    case "status":
      return {
        ...base,
        theme: "sun",
        label: w("orbitStatusLabel"),
        title: w(`orbitStatus_${o.status}`),
        sub: w(`orbitStatus_${o.status}Sub`),
      };
    case "twin": {
      const twin = extras.twin;
      if (!twin) return null;
      return {
        ...base,
        theme: "paper",
        label: w("orbitTwinLabel"),
        title: `@${twin.username}`,
        sub: twin.shared.length
          ? w("orbitTwinShared", { pct: Math.round(twin.match * 100), artists: twin.shared.join(", ") })
          : w("orbitTwinMatch", { pct: Math.round(twin.match * 100) }),
      };
    }
    case "summary":
      if (!top) return null;
      return {
        ...base,
        theme: "blue",
        label: "",
        title: w("orbitSummary", { year }),
        summary: {
          image: top.image,
          columns: [
            { label: w("orbitTopArtistsShort"), items: o.topArtists.map((a) => a.name) },
            { label: w("orbitTopSongsShort"), items: o.topTracks.map((t) => t.title) },
          ],
          stats: [
            { label: w("orbitMinutesShort"), value: num(o.minutes) },
            { label: w("orbitStatusLabel"), value: w(`orbitStatus_${o.status}`) },
          ],
        },
      };
  }
}
