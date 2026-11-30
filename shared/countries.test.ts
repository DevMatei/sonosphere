import { expect, test } from "bun:test";
import { COUNTRIES, COUNTRY_ALIASES, countryCode, countryName, countryNameOf } from "./countries";

const NOT_COUNTRIES = ["AC", "EU", "IC", "TA"];

test("lists unique ISO country codes with English names", () => {
  expect(COUNTRIES.length).toBeGreaterThan(200);
  const codes = COUNTRIES.map((c) => c.code);
  expect(new Set(codes).size).toBe(codes.length);
  for (const country of COUNTRIES) {
    expect(country.code).toMatch(/^[A-Z]{2}$/);
    expect(country.name).not.toBe("");
    expect(country.name).not.toBe(country.code);
    expect(NOT_COUNTRIES).not.toContain(country.code);
  }
  expect(codes).toContain("FR");
  expect(codes).toContain("GB");
  expect(codes).toContain("US");
});

test("every listed country name resolves back to its code", () => {
  expect(COUNTRIES.map((c) => countryCode(c.name))).toEqual(COUNTRIES.map((c) => c.code));
});

test("resolves country names and common aliases to ISO codes", () => {
  expect(countryCode("France")).toBe("FR");
  expect(countryCode("  france ")).toBe("FR");
  expect(countryCode("UNITED STATES")).toBe("US");
  expect(countryCode("uk")).toBe("GB");
  expect(countryCode("great britain")).toBe("GB");
  expect(countryCode("Holland")).toBe("NL");
  expect(countryCode("czech republic")).toBe("CZ");
  expect(countryCode("")).toBeUndefined();
  expect(countryCode("Narnia")).toBeUndefined();
  expect(countryCode("fr")).toBeUndefined();
});

test("returns the canonical English name for a code", () => {
  expect(countryNameOf("FR")).toBe("France");
  expect(countryNameOf("GB")).toBe("United Kingdom");
  expect(countryNameOf("US")).toBe("United States");
  expect(countryNameOf("JP")).toBe("Japan");
  expect(countryNameOf("fr")).toBe("");
  expect(countryNameOf("ZZ")).toBe("");
  expect(countryNameOf("")).toBe("");
});

test("maps aliases to canonical names and rejects unknown places", () => {
  expect(countryName("uk")).toBe("United Kingdom");
  expect(countryName("USA")).toBe("United States");
  expect(countryName("holland")).toBe("Netherlands");
  expect(countryName("czech republic")).toBe(countryNameOf("CZ"));
  expect(countryName("")).toBe("");
  expect(countryName("Narnia")).toBe("");
});

test("every alias is lowercase and points at a listed country", () => {
  const codes = new Set(COUNTRIES.map((c) => c.code));
  for (const [alias, code] of Object.entries(COUNTRY_ALIASES)) {
    expect(alias).toBe(alias.toLowerCase());
    expect(codes.has(code)).toBe(true);
    expect(countryName(alias)).toBe(countryNameOf(code));
  }
});
