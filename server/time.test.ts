import { beforeEach, expect, mock, test } from "bun:test";

const state = {
  rows: [] as { name: string }[],
  error: null as Error | null,
  calls: 0,
};

mock.module("./db/client", () => ({
  db: {
    execute: async () => {
      state.calls++;
      if (state.error) throw state.error;
      return state.rows;
    },
  },
  pg: {},
  databaseUrl: "postgres://unused",
  preflight: false,
  transact: async () => {
    throw new Error("unexpected transaction");
  },
  retrySql: async () => {
    throw new Error("unexpected query");
  },
  transactRetry: async () => {
    throw new Error("unexpected transaction");
  },
}));

const { localDay, midnight, validZone, wallTime, zoneFrom } = await import("./time");

beforeEach(() => {
  state.rows = [];
  state.error = null;
  state.calls = 0;
});

test("validZone accepts IANA names and rejects unusable input", () => {
  expect(validZone("Europe/Paris")).toBe("Europe/Paris");
  expect(validZone("UTC")).toBe("UTC");
  expect(validZone("America/New_York")).toBe("America/New_York");
  expect(validZone("Not/AZone")).toBeNull();
  expect(validZone("")).toBeNull();
  expect(validZone(null)).toBeNull();
  expect(validZone(42)).toBeNull();
  expect(validZone("a".repeat(65))).toBeNull();
});

test("wallTime resolves wall clocks in UTC and in fixed-offset zones", () => {
  expect(wallTime("2024-06-15", "12:34:56", "UTC")).toBe(Date.UTC(2024, 5, 15, 12, 34, 56) / 1000);
  expect(wallTime("2024-06-15", "12:34:56", null)).toBe(Date.UTC(2024, 5, 15, 12, 34, 56) / 1000);
  expect(wallTime("2024-01-15", "12:30", "Europe/Paris")).toBe(Date.UTC(2024, 0, 15, 11, 30) / 1000);
  expect(wallTime("2024-07-15", "12:30", "Europe/Paris")).toBe(Date.UTC(2024, 6, 15, 10, 30) / 1000);
  expect(wallTime("2024-06-15", "12:00", "Asia/Kathmandu")).toBe(Date.UTC(2024, 5, 15, 6, 15) / 1000);
});

test("wallTime handles the date rolling over in the zone", () => {
  expect(wallTime("2024-01-01", "00:30", "America/New_York")).toBe(Date.UTC(2024, 0, 1, 5, 30) / 1000);
  expect(wallTime("2024-01-31", "23:30", "Asia/Tokyo")).toBe(Date.UTC(2024, 0, 31, 14, 30) / 1000);
});

test("wallTime rejects times skipped by a DST jump", () => {
  expect(wallTime("2024-03-10", "02:30", "America/New_York")).toBeNull();
});

test("wallTime resolves repeated hours to one of the two instants", () => {
  expect(wallTime("2024-11-03", "01:30", "America/New_York")).toBe(Date.UTC(2024, 10, 3, 5, 30) / 1000);
});

test("wallTime rejects malformed dates and clocks", () => {
  for (const [date, time] of [
    ["2024-02-31", "12:00"],
    ["2023-02-29", "12:00"],
    ["2024-2-01", "12:00"],
    ["2024-13-01", "12:00"],
    ["2024-00-10", "12:00"],
    ["2024-01-01", "24:00"],
    ["2024-01-01", "12:60"],
    ["2024-01-01", "12:5"],
    ["2024-01-01", "12:00:60"],
    ["2024-01-01", "noon"],
  ] as const) {
    expect(wallTime(date, time, "UTC")).toBeNull();
  }
});

test("wallTime accepts leap days, optional seconds and single-digit hours", () => {
  expect(wallTime("2024-02-29", "7:05", "UTC")).toBe(Date.UTC(2024, 1, 29, 7, 5) / 1000);
  expect(wallTime("2024-01-01", "23:59:59", "UTC")).toBe(Date.UTC(2024, 0, 2, 0, 0, -1) / 1000);
});

test("zoneFrom clamps the reported offset and canonicalizes named zones", () => {
  expect(zoneFrom(new URLSearchParams("tz=60&zone=Europe/Paris"))).toEqual({
    name: "Europe/Paris",
    minutes: 60,
  });
  expect(zoneFrom(new URLSearchParams("tz=-330"))).toEqual({ name: null, minutes: -330 });
  expect(zoneFrom(new URLSearchParams("tz=901"))).toEqual({ name: null, minutes: 900 });
  expect(zoneFrom(new URLSearchParams("tz=-901"))).toEqual({ name: null, minutes: -900 });
  expect(zoneFrom(new URLSearchParams("tz=12.6"))).toEqual({ name: null, minutes: 13 });
  expect(zoneFrom(new URLSearchParams("tz=abc"))).toEqual({ name: null, minutes: 0 });
  expect(zoneFrom(new URLSearchParams())).toEqual({ name: null, minutes: 0 });
  expect(zoneFrom(new URLSearchParams("zone=Not/AZone"))).toEqual({ name: null, minutes: 0 });
});

test("localDay uses the named zone's calendar day", () => {
  const at = Date.UTC(2024, 0, 15, 20, 0) / 1000;
  expect(localDay({ name: "Asia/Tokyo", minutes: 540 }, at).toISOString()).toBe("2024-01-16T00:00:00.000Z");
  expect(localDay({ name: "America/Los_Angeles", minutes: -480 }, at).toISOString()).toBe("2024-01-15T00:00:00.000Z");
});

test("localDay shifts the instant for a fixed offset", () => {
  const at = Date.UTC(2024, 0, 15, 3, 0) / 1000;
  expect(localDay({ name: null, minutes: -300 }, at).toISOString()).toBe("2024-01-14T22:00:00.000Z");
  expect(localDay({ name: null, minutes: 0 }, at).toISOString()).toBe("2024-01-15T03:00:00.000Z");
});

test("midnight returns the start of the day in the zone", () => {
  expect(midnight({ name: null, minutes: 120 }, 2024, 0, 15)).toBe(Date.UTC(2024, 0, 15) / 1000 - 7200);
  expect(midnight({ name: "Asia/Tokyo", minutes: 0 }, 2024, 0, 15)).toBe(Date.UTC(2024, 0, 14, 15) / 1000);
  expect(midnight({ name: "Asia/Tokyo", minutes: 0 }, 2024, 12, 1)).toBe(Date.UTC(2024, 11, 31, 15) / 1000);
});

test("midnight follows the zone's DST offset", () => {
  expect(midnight({ name: "America/New_York", minutes: 0 }, 2024, 2, 10)).toBe(Date.UTC(2024, 2, 10, 5) / 1000);
  expect(midnight({ name: "America/New_York", minutes: 0 }, 2024, 2, 11)).toBe(Date.UTC(2024, 2, 11, 4) / 1000);
});

test("clockOf returns the zone name only when Postgres knows it", async () => {
  state.rows = [{ name: "Europe/Paris" }];
  const clock = await import(`./time.ts?clock=${crypto.randomUUID()}`);
  expect(await clock.clockOf({ name: "Europe/Paris", minutes: 60 })).toBe("Europe/Paris");
  expect(await clock.clockOf({ name: "Asia/Calcutta", minutes: 330 })).toBe(19_800);
  expect(await clock.clockOf({ name: null, minutes: -300 })).toBe(-18_000);
  expect(state.calls).toBe(1);
});

test("clockOf retries after a database failure", async () => {
  const clock = await import(`./time.ts?clock=${crypto.randomUUID()}`);
  state.error = new Error("database down");
  await expect(clock.clockOf({ name: "UTC", minutes: 0 })).rejects.toThrow("database down");
  expect(state.calls).toBe(1);

  state.error = null;
  state.rows = [{ name: "UTC" }];
  expect(await clock.clockOf({ name: "UTC", minutes: 0 })).toBe("UTC");
  expect(state.calls).toBe(2);
});
