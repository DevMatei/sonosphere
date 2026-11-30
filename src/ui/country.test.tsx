import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { CountryInput, Flag, PlaceInput } from "./country";

test("a known country starts as its localized name with a flag", () => {
  const $ = load(renderToStaticMarkup(<CountryInput value="United States" onChange={() => {}} />));
  expect($("input").val()).toBe("United States");
  expect($("input").attr("placeholder")).toBe("Search countries");
  expect($(".flag").length).toBe(1);
  expect($("[role=listbox]").length).toBe(0);
});

test("an alias snaps to its canonical country", () => {
  const $ = load(renderToStaticMarkup(<CountryInput value="UK" onChange={() => {}} />));
  expect($("input").val()).toBe("United Kingdom");
  expect($(".flag").length).toBe(1);
});

test("an unknown or empty value keeps the typed text and has no flag", () => {
  const unknown = load(renderToStaticMarkup(<CountryInput value="Atlantis" onChange={() => {}} />));
  expect(unknown("input").val()).toBe("Atlantis");
  expect(unknown(".flag").length).toBe(0);
  const empty = load(renderToStaticMarkup(<CountryInput value="" onChange={() => {}} />));
  expect(empty("input").val()).toBe("");
  expect(empty("input").attr("placeholder")).toBe("Search countries");
});

test("place inputs are labelled by field and never suggest before typing", () => {
  const city = load(renderToStaticMarkup(<PlaceInput field="city" value="Berlin" onChange={() => {}} />));
  expect(city("input").val()).toBe("Berlin");
  expect(city("input").attr("placeholder")).toBeUndefined();
  expect(city("[role=listbox]").length).toBe(0);
  const venue = load(renderToStaticMarkup(<PlaceInput field="venue" value="" onChange={() => {}} required />));
  expect(venue("input").val()).toBe("");
  expect(venue("[role=listbox]").length).toBe(0);
});

test("flags render only for codes the icon set knows", () => {
  expect(renderToStaticMarkup(<Flag code="JP" />)).toContain('class="flag"');
  expect(renderToStaticMarkup(<Flag code="ZZ" />)).toBe("");
});
