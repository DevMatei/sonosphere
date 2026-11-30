import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { Arrow, Ico, Spinner, arrowed } from "./icons";
import { t } from "./i18n";

test("icons render accessible Phosphor SVGs", () => {
  const $ = load(renderToStaticMarkup(<Ico.Play />));
  const svg = $("svg");
  expect(svg.attr("class")).toBe("ico");
  expect(svg.attr("aria-hidden")).toBe("true");
  expect(svg.attr("viewBox")).toBe("0 0 256 256");
  expect(svg.attr("fill")).toBe("currentColor");
  expect($("path").length).toBeGreaterThan(0);
});

test("directional icons flip in right-to-left layouts", () => {
  const left = load(renderToStaticMarkup(<Ico.Left />));
  const right = load(renderToStaticMarkup(<Ico.Right />));
  const chevron = load(renderToStaticMarkup(<Ico.Chevron />));
  expect(left("svg").attr("class")).toContain("flip-rtl");
  expect(right("svg").attr("class")).toContain("flip-rtl");
  expect(chevron("svg").attr("class")).toContain("flip-rtl");
  expect(load(renderToStaticMarkup(<Ico.ChevDown />))("svg").attr("class")).not.toContain("flip-rtl");
});

test("stateful icons switch their filled variant", () => {
  const off = load(renderToStaticMarkup(<Ico.Heart />)).html();
  const on = load(renderToStaticMarkup(<Ico.Heart on />)).html();
  expect(on).not.toBe(off);
  expect(on).toContain("path");
  expect(load(renderToStaticMarkup(<Ico.ThumbsUp />)).html()).not.toBe(
    load(renderToStaticMarkup(<Ico.ThumbsUp on />)).html()
  );
  expect(load(renderToStaticMarkup(<Ico.ThumbsDown />)).html()).not.toBe(
    load(renderToStaticMarkup(<Ico.ThumbsDown on />)).html()
  );
});

test("the Discord mark is drawn inline", () => {
  const $ = load(renderToStaticMarkup(<Ico.Discord />));
  expect($("svg").attr("viewBox")).toBe("0 0 24 24");
  expect($("path").attr("d")).toStartWith("M20.317");
});

test("Arrow draws an icon with screen-reader text", () => {
  const $ = load(renderToStaticMarkup(<Arrow />));
  expect($("span.arrow").length).toBe(1);
  expect($("span.arrow svg").length).toBe(1);
  expect($("span.arrow").text()).toBe(t("common.arrowTo"));

  const custom = load(renderToStaticMarkup(<Arrow say="becomes" />));
  expect(custom("span.arrow").text()).toBe("becomes");
});

test("arrowed only rewrites strings containing the separator", () => {
  expect(arrowed(null)).toBeNull();
  expect(arrowed("plain label")).toBe("plain label");
  expect(arrowed("")).toBe("");

  const $ = load(renderToStaticMarkup(<div>{arrowed("old → new → final")}</div>));
  expect($("div").text()).toBe("oldtonewtofinal");
  expect($("span.arrow").length).toBe(2);
  expect($("div").text()).not.toContain("→");
});

test("Spinner exposes a status and an optional page class", () => {
  const normal = load(renderToStaticMarkup(<Spinner />));
  expect(normal(".spinner").attr("role")).toBe("status");
  expect(normal(".spinner").attr("aria-label")).toBe(t("common.loading"));
  expect(normal(".spinner").hasClass("page-spinner")).toBe(false);

  const page = load(renderToStaticMarkup(<Spinner page />));
  expect(page(".spinner").hasClass("page-spinner")).toBe(true);
});
