import { expect, test } from "bun:test";
import type { ListeningStats } from "../../../shared/listening";
import { installBrowserStubs, renderPage } from "../test-utils";

installBrowserStubs();
const { StatsBody } = await import("./stats");

const stats: ListeningStats = {
  year: 2024,
  firstYear: 2020,
  today: "2024-12-31",
  days: [
    { date: "2024-01-01", count: 5 },
    { date: "2024-01-02", count: 0 },
    { date: "2024-02-10", count: 9 },
  ],
  activeDays: 2,
  longestStreak: { days: 2, end: "2024-01-02" },
  currentStreak: 1,
  topShare: 0.42,
};

test("renders the year in review with its pixel grid and listening stats", () => {
  const $ = renderPage(<StatsBody s={stats} name="alice" />);
  expect($("h2.report-title").text()).toContain("user.statsTitle");
  expect($("h2.report-title").text()).toContain("alice");
  expect($("h2.report-title").text()).toContain("2024");
  expect($(".stats.boxed .stat").length).toBe(5);
  expect($(".stat-value").first().text()).toBe("3");
  expect($(".stat-value").eq(1).text()).toBe("9");
  expect($(".stat-value").eq(4).text()).toBe("42%");
  expect($("a[href^='/api/user/year-card']").attr("href")?.startsWith("/api/user/year-card?name=alice&year=2024")).toBe(
    true
  );
  expect($(".pixels-month").length).toBe(12);
  expect($(".pixels-day").length).toBe(7);
  expect($("a.pixel").length).toBe(2);
  expect($("a.pixel").first().attr("href")).toBe("/user/alice/library?from=2024-01-01&to=2024-01-01");
  expect($("a.pixel").first().attr("aria-label")).toBe("user.pixelTip");
  expect($("span.pixel.future").length).toBe(0);
});

test("marks days after today as future instead of linking them", () => {
  const $ = renderPage(<StatsBody s={{ ...stats, today: "2024-01-15" }} name="alice" />);
  expect($("span.pixel.future").length).toBeGreaterThan(0);
  expect($("a.pixel").length).toBe(1);
});

test("shows the no-scrobbles state for an empty year", () => {
  const $ = renderPage(
    <StatsBody
      s={{ ...stats, days: [], activeDays: 0, longestStreak: { days: 0, end: null }, currentStreak: 0 }}
      name="alice"
    />
  );
  expect($(".state.empty").text()).toBe("user.noScrobblesIn");
  expect($(".pixels").length).toBe(0);
});
