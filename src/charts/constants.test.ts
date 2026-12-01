import "../test-i18n";
import { expect, test } from "bun:test";
import { CHART_PERIODS, type ChartPeriod } from "../../shared/charts";
import { periodLabel, periodOptions, titleOptions } from "./constants";

test("labels every chart period", () => {
  expect(periodLabel("weekly")).toBe("Weekly");
  expect(periodLabel("monthly")).toBe("Monthly");
  expect(periodLabel("quarterly")).toBe("Quarterly");
  expect(periodLabel("half")).toBe("Half-yearly");
  expect(periodLabel("yearly")).toBe("Yearly");
  expect(periodLabel("all")).toBe("Overall");
});

test("offers every shared period in order, then custom dates", () => {
  const options = periodOptions();
  const keys = Object.keys(CHART_PERIODS) as ChartPeriod[];

  expect(options).toEqual([
    ...keys.map((key): [string, string] => [key, periodLabel(key)]),
    ["custom", "Custom dates"],
  ]);
});

test("offers all three title modes", () => {
  expect(titleOptions()).toEqual([
    ["titles", "Names"],
    ["plays", "Names + play counts"],
    ["none", "No titles"],
  ]);
});

test("builds fresh option lists on every call", () => {
  const periods = periodOptions();
  const titles = titleOptions();
  periods.push(["custom", "changed"]);
  titles.pop();

  expect(periodOptions()).toHaveLength(Object.keys(CHART_PERIODS).length + 1);
  expect(titleOptions()).toHaveLength(3);
});
