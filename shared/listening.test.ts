import { describe, expect, test } from "bun:test";
import { MILESTONES, daysBetween, reportStart, reportType, streaks } from "./listening";

describe("reportType", () => {
  test("keeps supported report types", () => {
    expect(reportType("week")).toBe("week");
    expect(reportType("month")).toBe("month");
    expect(reportType("year")).toBe("year");
    expect(reportType("all")).toBe("all");
  });

  test("falls back to the weekly report", () => {
    expect(reportType(null)).toBe("week");
    expect(reportType(undefined)).toBe("week");
    expect(reportType("")).toBe("week");
    expect(reportType("Month")).toBe("week");
    expect(reportType("quarter")).toBe("week");
  });
});

describe("reportStart", () => {
  test("opens weekly and monthly reports on the last finished period", () => {
    expect(reportStart("week")).toBe(1);
    expect(reportStart("month")).toBe(1);
  });

  test("opens yearly and all-time reports on the current period", () => {
    expect(reportStart("year")).toBe(0);
    expect(reportStart("all")).toBe(0);
  });
});

describe("MILESTONES", () => {
  test("are positive, unique, and ascending", () => {
    expect(MILESTONES[0]).toBe(1);
    expect(MILESTONES.at(-1)).toBe(1_000_000);
    expect(MILESTONES.every((n) => Number.isInteger(n) && n > 0)).toBe(true);
    expect(new Set(MILESTONES).size).toBe(MILESTONES.length);
    expect(MILESTONES).toEqual([...MILESTONES].sort((a, b) => a - b));
  });
});

describe("streaks", () => {
  test("returns no streak for an empty history", () => {
    expect(streaks([])).toEqual({ longest: { days: 0, end: null }, last: 0 });
  });

  test("counts a single day and consecutive runs", () => {
    expect(streaks(["2024-05-05"])).toEqual({ longest: { days: 1, end: "2024-05-05" }, last: 1 });
    expect(streaks(["2024-01-01", "2024-01-02", "2024-01-03"])).toEqual({
      longest: { days: 3, end: "2024-01-03" },
      last: 3,
    });
  });

  test("keeps the longest run when the final run is shorter", () => {
    expect(streaks(["2024-01-01", "2024-01-02", "2024-01-03", "2024-01-04", "2024-01-06"])).toEqual({
      longest: { days: 4, end: "2024-01-04" },
      last: 1,
    });
  });

  test("keeps the last run when it is the longest", () => {
    expect(streaks(["2024-01-01", "2024-01-03", "2024-01-04", "2024-01-05"])).toEqual({
      longest: { days: 3, end: "2024-01-05" },
      last: 3,
    });
  });

  test("ties keep the earlier run", () => {
    expect(streaks(["2024-01-01", "2024-01-02", "2024-01-04", "2024-01-05"])).toEqual({
      longest: { days: 2, end: "2024-01-02" },
      last: 2,
    });
  });

  test("counts across month, year, and leap-day boundaries", () => {
    expect(streaks(["2024-02-28", "2024-02-29", "2024-03-01"])).toEqual({
      longest: { days: 3, end: "2024-03-01" },
      last: 3,
    });
    expect(streaks(["2024-12-31", "2025-01-01"])).toEqual({
      longest: { days: 2, end: "2025-01-01" },
      last: 2,
    });
  });
});

describe("daysBetween", () => {
  test("counts whole days between dates", () => {
    expect(daysBetween("2024-01-01", "2024-01-01")).toBe(0);
    expect(daysBetween("2024-01-01", "2024-01-02")).toBe(1);
    expect(daysBetween("2024-02-28", "2024-03-01")).toBe(2);
    expect(daysBetween("2024-12-31", "2025-01-01")).toBe(1);
  });

  test("is negative when the end precedes the start", () => {
    expect(daysBetween("2025-01-02", "2025-01-01")).toBe(-1);
  });
});
