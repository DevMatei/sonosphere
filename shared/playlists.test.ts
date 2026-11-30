import { expect, test } from "bun:test";
import playlists from "./i18n/en/playlists";
import { TEMPLATE_IDS } from "./playlists";

test("lists every playlist template once", () => {
  expect(TEMPLATE_IDS).toEqual(["repeat", "month", "favourites", "forgotten", "fresh", "yearAgo", "loved"]);
  expect(new Set(TEMPLATE_IDS).size).toBe(TEMPLATE_IDS.length);
  for (const id of TEMPLATE_IDS) {
    expect(id).toMatch(/^[a-z][a-zA-Z]*$/);
  }
});

test("every template has an English title and blurb", () => {
  const text: Record<string, string> = playlists;
  for (const id of TEMPLATE_IDS) {
    expect(text[`${id}Title`]).toBeTruthy();
    expect(text[`${id}Blurb`]).toBeTruthy();
  }
});
