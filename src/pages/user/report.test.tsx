import { expect, test } from "bun:test";
import type { Counts, Report as ReportData, TopTrack } from "../../../shared/listening";
import { installBrowserStubs, renderPage, setApi } from "../test-utils";

installBrowserStubs();
const { Report } = await import("./report");

const counts = (playcount: number): Counts => ({
  playcount,
  listeners: 0,
  artists: 6,
  albums: 8,
  tracks: 20,
});
const track: TopTrack = {
  id: 5,
  title: "Heaven or Las Vegas",
  duration: 280,
  artist: "Cocteau Twins",
  album: "Heaven or Las Vegas",
  image: null,
  playcount: 11,
  listeners: 4,
  loved: 0,
};
const report = (playcount: number, previous = 20): ReportData => ({
  type: "week",
  offset: 0,
  start: 1_704_067_200,
  end: 1_704_672_000,
  totals: counts(playcount),
  previous: counts(previous),
  listeningSeconds: 7_500,
  buckets: [
    { key: "2024-01-01", label: "Mon", count: 10 },
    { key: "2024-01-02", label: "Tue", count: 32 },
  ],
  clock: [
    { hour: 8, count: 12 },
    { hour: 20, count: 30 },
  ],
  topArtists: [{ id: 1, name: "Cocteau Twins", image: null, playcount: 32, listeners: 8 }],
  topAlbums: [{ id: 2, title: "Treasure", image: null, artist: "Cocteau Twins", playcount: 32, listeners: 8 }],
  topTracks: [track],
  newArtists: { count: 0, items: [] },
  tags: [
    { name: "dream pop", weight: 10 },
    { name: "shoegaze", weight: 5 },
  ],
});

function useReport(data: ReportData) {
  setApi((path) => (path.startsWith("/user/report") ? data : null));
}

test("renders a weekly listening report with totals, charts and rankings", () => {
  useReport(report(42));
  const $ = renderPage(<Report name="alice" type="week" />, {
    route: "/user/alice/listening-report/week?offset=0",
  });
  expect($("h2.report-title").text()).toContain("user.weekInMusic");
  expect($("h2.report-title").text()).toContain("alice");
  expect($("h2.report-title").text()).toContain("user.soFar");
  expect($(".stats.boxed .stat").length).toBe(5);
  expect($(".stat-value").first().text()).toBe("42");
  expect($("figure").length).toBe(2);
  expect($("p.muted.small").text()).toContain("user.busiestWith");
  expect($("p.muted.small").text()).toContain("user.peakHour");
  expect($("a[href='/music/Cocteau+Twins/_/Heaven+or+Las+Vegas']").text()).toBe("Heaven or Las Vegas");
  expect($("a[href^='/tag/']").length).toBe(2);
  expect($(".state.empty").length).toBe(0);
});

test("reports missing earlier data when the previous period is empty", () => {
  useReport(report(42, 0));
  const text = renderPage(<Report name="alice" type="week" />).text();
  expect(text).toContain("user.noEarlierData");
  expect(text).toContain("user.percent");
});

test("report counts link to exact library items with an inclusive last day", () => {
  useReport({
    ...report(42),
    start: new Date(2024, 2, 4).getTime() / 1000,
    end: new Date(2024, 2, 11).getTime() / 1000,
  });
  const $ = renderPage(<Report name="alice" type="week" />);
  const hrefs = $(".three .c-bar a")
    .map((_, link) => $(link).attr("href"))
    .get();
  expect(hrefs).toEqual([
    "/user/alice/library?artistId=1&from=2024-03-04&to=2024-03-10",
    "/user/alice/library?albumId=2&from=2024-03-04&to=2024-03-10",
    "/user/alice/library?trackId=5&from=2024-03-04&to=2024-03-10",
  ]);
});

test("shows the no-scrobbles state for an empty report", () => {
  useReport({ ...report(0), buckets: [], clock: [] });
  const $ = renderPage(<Report name="alice" type="week" />);
  expect($(".state.empty").text()).toBe("user.noScrobblesWeek");
  expect($(".stats").length).toBe(0);
});

test("the all-time report has no earlier or later controls", () => {
  useReport({ ...report(42), type: "all", start: 1_600_000_000, end: 1_704_672_000 });
  const $ = renderPage(<Report name="alice" type="all" />, { route: "/user/alice/listening-report/all" });
  expect($(".toolbar .row").length).toBe(0);
  expect($("nav.tabs.sub a.active").text()).toBe("common.allTime");
  expect($(".stat-value").first().text()).toBe("42");
  expect($(".three .c-bar a").last().attr("href")).toBe("/user/alice/library?trackId=5");
});

test("comparison starts with two date ranges and does not fetch a report before submission", () => {
  const paths: string[] = [];
  setApi((path) => {
    paths.push(path);
    return null;
  });
  const $ = renderPage(<Report name="alice" type="compare" />, { route: "/user/alice/listening-report/compare" });
  expect($("nav.tabs.sub a.active").text()).toBe("user.compareReports");
  expect(
    $("form input[type=date][required]")
      .map((_, input) => $(input).attr("name"))
      .get()
  ).toEqual(["baselineFrom", "baselineTo", "comparedFrom", "comparedTo"]);
  expect($(".toolbar .row").length).toBe(0);
  expect(paths).toEqual([]);
});
