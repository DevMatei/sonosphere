import { expect, test } from "bun:test";
import { zoneAt } from "./time";

test("looks up the zone of a coordinate", () => {
  expect(zoneAt(52.52, 13.405)).toBe("Europe/Berlin");
  expect(zoneAt(40.7128, -74.006)).toBe("America/New_York");
});

test("returns nothing when either coordinate is missing", () => {
  expect(zoneAt(null, 13.405)).toBeNull();
  expect(zoneAt(52.52, null)).toBeNull();
  expect(zoneAt(null, null)).toBeNull();
});

test("returns nothing for coordinates the lookup rejects", () => {
  expect(zoneAt(91, 181)).toBeNull();
  expect(zoneAt(-91, 0)).toBeNull();
  expect(zoneAt(Number.NaN, 0)).toBeNull();
});
