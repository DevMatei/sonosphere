import { expect, test } from "bun:test";
import { INVITE_TIERS, LINKED_ROLE, shortestUsername, tierFor } from "./invites";

test("awards each tier at its invite threshold", () => {
  expect(INVITE_TIERS.map((tier) => tier.invited)).toEqual([1, 5, 25]);
  expect(tierFor(1)).toBe(0);
  expect(tierFor(5)).toBe(1);
  expect(tierFor(25)).toBe(2);
});

test("uses the highest tier reached by the invite count", () => {
  expect(tierFor(0)).toBe(-1);
  expect(tierFor(-10)).toBe(-1);
  expect(tierFor(4)).toBe(0);
  expect(tierFor(24)).toBe(1);
  expect(tierFor(1000)).toBe(2);
});

test("shrinks the shortest available username at 25 and 100 invites", () => {
  expect(shortestUsername(0)).toBe(3);
  expect(shortestUsername(1)).toBe(3);
  expect(shortestUsername(24)).toBe(3);
  expect(shortestUsername(25)).toBe(2);
  expect(shortestUsername(99)).toBe(2);
  expect(shortestUsername(100)).toBe(1);
  expect(shortestUsername(10_000)).toBe(1);
});

test("describes each tier with a unique role and cosmetics", () => {
  for (const tier of INVITE_TIERS) {
    expect(tier.role.length).toBeGreaterThan(0);
    expect(tier.color).toMatch(/^#[0-9a-f]{6}$/);
    expect(tier.cosmetics.length).toBeGreaterThan(0);
    expect(tier.earlyAccess).toBe(tier.invited > 1);
  }
  expect(new Set(INVITE_TIERS.map((tier) => tier.role)).size).toBe(INVITE_TIERS.length);
  expect(new Set(INVITE_TIERS.flatMap((tier) => tier.cosmetics)).size).toBe(
    INVITE_TIERS.flatMap((tier) => tier.cosmetics).length
  );
});

test("links every scrobbler to the default Discord role", () => {
  expect(LINKED_ROLE).toEqual({ role: "Scrobbler", color: "#ffd257" });
});
