import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { Lockup, Mark } from "./brand";

test("mark is a decorative record glyph", () => {
  const $ = load(renderToStaticMarkup(<Mark />));
  const svg = $("svg");
  expect(svg.attr("class")).toBe("brand-mark");
  expect(svg.attr("viewBox")).toBe("0 0 40 40");
  expect(svg.attr("aria-hidden")).toBe("true");
  expect(svg.attr("fill")).toBe("currentColor");
  expect(svg.find("circle").attr("r")).toBe("11");
  expect(svg.find("ellipse").attr("rx")).toBe("18.5");
});

test("lockup combines the mark with the wordmark and accepts a custom class", () => {
  const $ = load(renderToStaticMarkup(<Lockup className="hero-brand" />));
  const svg = $("svg");
  expect(svg.attr("class")).toBe("hero-brand");
  expect(svg.attr("viewBox")).toBe("0 0 6076 935");
  expect(svg.find("path").length).toBe(1);
  expect((svg.find("path").attr("d") ?? "").length).toBeGreaterThan(1000);
  expect(svg.find("g[transform]").length).toBe(1);
});
