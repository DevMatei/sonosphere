import { expect, test } from "bun:test";
import { LABEL_ICONS } from "./user-labels";

test("offers a non-empty list of lowercase icon names", () => {
  expect(LABEL_ICONS.length).toBeGreaterThan(0);
  expect(LABEL_ICONS[0]).toBe("star");
  for (const icon of LABEL_ICONS) expect(icon).toMatch(/^[a-z]+$/);
});

test("does not repeat an icon", () => {
  expect(new Set(LABEL_ICONS).size).toBe(LABEL_ICONS.length);
});

test("includes the icon used for invite tier labels", () => {
  expect(LABEL_ICONS).toContain("medal");
});
