import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { phosphorIcon } from "./phosphor-icon";

const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><path d="M0 0h1" /></svg>';

test("wraps only the inner markup of a Phosphor SVG", () => {
  const Icon = phosphorIcon(svg);
  const $ = load(renderToStaticMarkup(<Icon />));
  expect($("svg").attr("viewBox")).toBe("0 0 256 256");
  expect($("svg").attr("fill")).toBe("currentColor");
  expect($("path").attr("d")).toBe("M0 0h1");
  expect($("svg").attr("xmlns")).toBe("http://www.w3.org/2000/svg");
});

test("forwards size and native SVG attributes", () => {
  const Icon = phosphorIcon(svg);
  const $ = load(renderToStaticMarkup(<Icon size={24} className="ico" aria-hidden focusable="false" />));
  expect($("svg").attr("width")).toBe("24");
  expect($("svg").attr("height")).toBe("24");
  expect($("svg").attr("class")).toBe("ico");
  expect($("svg").attr("aria-hidden")).toBe("true");
  expect($("svg").attr("focusable")).toBe("false");
  expect($("path").length).toBe(1);
});

test("accepts a string size for em-based icons", () => {
  const Icon = phosphorIcon(svg);
  const $ = load(renderToStaticMarkup(<Icon size="2em" />));
  expect($("svg").attr("width")).toBe("2em");
  expect($("svg").attr("height")).toBe("2em");
});
