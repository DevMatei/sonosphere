import { expect, test } from "bun:test";
import { canSuggestEventPlace } from "./events";

test("suggests a place once the query has three letters or digits in a row", () => {
  for (const query of ["Ber", "Berlin", "123", "a1b2", "café", "Ång", "東京タワー", "abc-def"]) {
    expect(canSuggestEventPlace(query)).toBe(true);
  }
});

test("skips suggestions for short or separated queries", () => {
  for (const query of ["", " ", "ab", "12", "a b", "a-b-c", "ab-cd", "東京", "__", "!!", "a1", " x y "]) {
    expect(canSuggestEventPlace(query)).toBe(false);
  }
});
