import { expect, test } from "bun:test";
import { parseReleaseFilter } from "./charts";

const none = { year: null, decade: null };

test("parses a four digit year", () => {
  expect(parseReleaseFilter("1994")).toEqual({ year: 1994, decade: null });
  expect(parseReleaseFilter("2026")).toEqual({ year: 2026, decade: null });
});

test("accepts the year range boundaries", () => {
  expect(parseReleaseFilter("1900")).toEqual({ year: 1900, decade: null });
  expect(parseReleaseFilter("2100")).toEqual({ year: 2100, decade: null });
});

test("rejects years outside 1900 to 2100", () => {
  expect(parseReleaseFilter("1899")).toEqual(none);
  expect(parseReleaseFilter("2101")).toEqual(none);
  expect(parseReleaseFilter("0000")).toEqual(none);
});

test("parses decades that start on a multiple of ten", () => {
  expect(parseReleaseFilter("1900s")).toEqual({ year: null, decade: 1900 });
  expect(parseReleaseFilter("1990s")).toEqual({ year: null, decade: 1990 });
  expect(parseReleaseFilter("2000s")).toEqual({ year: null, decade: 2000 });
  expect(parseReleaseFilter("1990S")).toEqual({ year: null, decade: 1990 });
});

test("rejects decades before 1900 or not on a decade boundary", () => {
  expect(parseReleaseFilter("1890s")).toEqual(none);
  expect(parseReleaseFilter("1994s")).toEqual(none);
});

test("trims surrounding whitespace", () => {
  expect(parseReleaseFilter(" 1994 ")).toEqual({ year: 1994, decade: null });
  expect(parseReleaseFilter("\t1990s\n")).toEqual({ year: null, decade: 1990 });
});

test("returns an empty filter for anything else", () => {
  for (const value of ["", "  ", "94", "19944", "1994-1999", "1994.0", "-1994", "year", "s"]) {
    expect(parseReleaseFilter(value)).toEqual(none);
  }
});
