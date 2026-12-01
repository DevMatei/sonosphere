import type { ComparisonPeriod, ReportComparison } from "../../shared/listening";
import { bad } from "../http";
import { localDay, midnight, wallTime, type Zone } from "../time";
import { artistMovers, listeningSeconds, newArtists, playcount } from "./repo";

export async function compareReports(userId: number, query: URLSearchParams, zone: Zone): Promise<ReportComparison> {
  const today = localDay(zone).toISOString().slice(0, 10);
  const range = (prefix: "baseline" | "compared") => {
    const from = query.get(`${prefix}From`) ?? "";
    const to = query.get(`${prefix}To`) ?? "";
    if (from < "1970-01-01" || from > to || to > today) bad("invalidComparisonDates");
    const start = wallTime(from, "00:00", null);
    const end = wallTime(to, "00:00", null);
    if (start === null || end === null) return bad("invalidComparisonDates");
    const boundary = (seconds: number, days: number) => {
      const d = new Date(seconds * 1000);
      return midnight(zone, d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + days);
    };
    return { from, to, bounds: [boundary(start, 0), boundary(end, 1)] as [number, number] };
  };
  const baseline = range("baseline");
  const compared = range("compared");

  const summarize = async ({ from, to, bounds: [start, end] }: typeof baseline): Promise<ComparisonPeriod> => {
    const [plays, seconds, discoveries] = await Promise.all([
      playcount({ userId, from: start, to: end }),
      listeningSeconds(userId, start, end),
      newArtists(userId, start, end),
    ]);
    return {
      from,
      to,
      playcount: plays,
      listeningSeconds: seconds,
      newArtists: { count: discoveries.length, items: discoveries.slice(0, 6) },
    };
  };
  const [a, b, movers] = await Promise.all([
    summarize(baseline),
    summarize(compared),
    artistMovers(userId, baseline.bounds, compared.bounds),
  ]);
  return { baseline: a, compared: b, movers };
}
