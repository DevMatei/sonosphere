import { beforeEach, expect, mock, test } from "bun:test";

const state = {
  rows: [] as { key: string; value: string }[],
  saved: [] as [string, string][][],
};

mock.module("../../shared/log", () => ({
  logger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }),
}));

mock.module("./repo", () => ({
  storedSettings: async () => state.rows,
  storeSettings: async (entries: [string, string][]) => {
    state.saved.push(entries);
  },
}));

const { saveSettings, setting, settings } = await import("./settings");

beforeEach(async () => {
  await saveSettings({});
  state.rows = [];
  state.saved = [];
});

test("settings reuses a read until a save invalidates it", async () => {
  expect(await setting("maxShoutLength")).toBe(1000);
  state.rows = [{ key: "maxShoutLength", value: "500" }];
  expect(await setting("maxShoutLength")).toBe(1000);
  await saveSettings({ maxShoutLength: 500 });
  expect(await setting("maxShoutLength")).toBe(500);
});

test("an empty store uses the documented defaults", async () => {
  expect(await settings()).toEqual({
    registrationsOpen: true,
    announcement: "",
    announcementTone: "info",
    announcementId: 0,
    maxShoutLength: 1000,
  });
  expect(await setting("maxShoutLength")).toBe(1000);
});

test("stored values are parsed, while unknown keys are ignored", async () => {
  state.rows = [
    { key: "registrationsOpen", value: "false" },
    { key: "announcement", value: '"Maintenance tonight"' },
    { key: "announcementTone", value: '"warning"' },
    { key: "announcementId", value: "12" },
    { key: "maxShoutLength", value: "500" },
    { key: "unrelated", value: "true" },
  ];

  expect(await settings()).toEqual({
    registrationsOpen: false,
    announcement: "Maintenance tonight",
    announcementTone: "warning",
    announcementId: 12,
    maxShoutLength: 500,
  });
});

test("unreadable or wrongly typed values fall back per key", async () => {
  const logged = console.debug;
  console.debug = () => {};
  try {
    state.rows = [
      { key: "registrationsOpen", value: "not json" },
      { key: "announcement", value: "42" },
      { key: "announcementTone", value: '"error"' },
      { key: "announcementId", value: "{broken" },
      { key: "maxShoutLength", value: "null" },
    ];

    expect(await settings()).toEqual({
      registrationsOpen: true,
      announcement: "",
      announcementTone: "info",
      announcementId: 0,
      maxShoutLength: 1000,
    });
  } finally {
    console.debug = logged;
  }
});

test("saving only writes known, defined keys and serialises their values", async () => {
  await saveSettings({
    registrationsOpen: false,
    announcement: "",
    announcementTone: "warning",
    announcementId: 3,
    maxShoutLength: 250,
    unknown: "ignored",
  } as never);
  await saveSettings({ announcement: undefined, maxShoutLength: 10 });

  expect(state.saved).toEqual([
    [
      ["registrationsOpen", "false"],
      ["announcement", '""'],
      ["announcementTone", '"warning"'],
      ["announcementId", "3"],
      ["maxShoutLength", "250"],
    ],
    [["maxShoutLength", "10"]],
  ]);
});
