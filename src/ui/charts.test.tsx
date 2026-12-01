import "../test-i18n";
import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { BarChart, weekTrend } from "./charts";

const data = [
  { label: "Mon", value: 4 },
  { label: "Tue", value: 10, tip: "Tuesday plays" },
  { label: "Wed", value: 0 },
];

test("draws bars scaled to the largest value with an accessible label each", () => {
  const $ = load(renderToStaticMarkup(<BarChart data={data} height={120} />));
  const figure = $("figure");
  expect(figure.attr("dir")).toBe("ltr");
  expect(figure.text()).toContain("10");
  const columns = figure.find("figure > div:nth-child(2) > div");
  expect(columns.length).toBe(3);
  const heights = columns.map((_, column) => $(column).find("div").attr("style")).get();
  expect(heights).toEqual(["height:40%", "height:100%", "height:0%"]);
  expect(columns.eq(0).attr("aria-label")).toContain("Mon");
  expect(columns.eq(0).attr("aria-label")).toContain("4");
  expect(columns.eq(1).attr("aria-label")).toContain("Tuesday plays");
  expect(columns.eq(1).attr("tabindex")).toBe("0");
  expect(figure.find("figcaption").length).toBe(0);
});

test("every label is shown by default and every other one when requested", () => {
  const $ = load(renderToStaticMarkup(<BarChart data={data} every={2} />));
  const labels = $("figure > div:last-child > span")
    .map((_, label) => $(label).text())
    .get();
  expect(labels).toEqual(["Mon", "", "Wed"]);
});

test("an empty series still renders the figure without bars", () => {
  const $ = load(renderToStaticMarkup(<BarChart data={[]} />));
  expect($("figure").length).toBe(1);
  expect($("figure").text()).toContain("1");
  expect($("figure > div:nth-child(2) > div").length).toBe(0);
});

test("weekTrend maps catalogue points to chart labels and tooltips", () => {
  const points = weekTrend([
    { start: 1700000000, count: 12 },
    { start: 1700600000, count: 0 },
  ]);
  expect(points.length).toBe(2);
  expect(points[0].value).toBe(12);
  expect(points[0].label.length).toBeGreaterThan(0);
  expect(points[0].tip).toContain("Week of");
  expect(points[1].value).toBe(0);
});
