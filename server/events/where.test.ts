import { expect, test } from "bun:test";
import { whereFrom } from "./where";

const headers = (values: Record<string, string>) => new Headers(values);

const latin1 = (text: string) => String.fromCharCode(...new TextEncoder().encode(text));

test("reads the country name, city and coordinates from Cloudflare headers", () => {
  expect(
    whereFrom(
      headers({
        "cf-ipcountry": "de",
        "cf-ipcity": "Berlin",
        "cf-iplatitude": "52.52",
        "cf-iplongitude": "13.405",
      })
    )
  ).toEqual({ lat: 52.52, lon: 13.405, city: "Berlin", country: "Germany" });
});

test("decodes a city that arrived as UTF-8 bytes in a Latin-1 header", () => {
  expect(
    whereFrom(
      headers({
        "cf-ipcountry": "CH",
        "cf-ipcity": latin1("Zürich"),
        "cf-iplatitude": "47.37",
        "cf-iplongitude": "8.54",
      })
    )
  ).toEqual({ lat: 47.37, lon: 8.54, city: "Zürich", country: "Switzerland" });
});

test("rejects unknown, missing, Tor and malformed country codes", () => {
  expect(whereFrom(headers({ "cf-ipcountry": "XX" }))).toBeNull();
  expect(whereFrom(headers({ "cf-ipcountry": "T1" }))).toBeNull();
  expect(whereFrom(headers({ "cf-ipcountry": "USA" }))).toBeNull();
  expect(whereFrom(headers({}))).toBeNull();
});

test("keeps the country but drops coordinates unless both are finite", () => {
  expect(whereFrom(headers({ "cf-ipcountry": "FR", "cf-iplatitude": "48.85" }))).toEqual({
    lat: null,
    lon: null,
    city: "",
    country: "France",
  });
  expect(
    whereFrom(
      headers({
        "cf-ipcountry": "FR",
        "cf-iplatitude": "north",
        "cf-iplongitude": "2.35",
      })
    )
  ).toEqual({ lat: null, lon: null, city: "", country: "France" });
});

test("accepts zero coordinates", () => {
  expect(
    whereFrom(
      headers({
        "cf-ipcountry": "GH",
        "cf-iplatitude": "0",
        "cf-iplongitude": "0",
      })
    )
  ).toEqual({ lat: 0, lon: 0, city: "", country: "Ghana" });
});
