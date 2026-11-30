import { expect, test } from "bun:test";
import { pickMain, type MainCandidate } from "./main";

const candidate = (entryId: number, imageId: string, score: number, createdAt: number): MainCandidate => ({
  entryId,
  imageId,
  score,
  createdAt,
});

test("an empty gallery has no main picture", () => {
  expect(pickMain([], null)).toBeNull();
  expect(pickMain([], "current")).toBeNull();
});

test("the highest score wins and ties go to the oldest entry", () => {
  const older = candidate(4, "older", 7, 100);
  const newer = candidate(2, "newer", 7, 200);
  const lower = candidate(1, "lower", 6, 50);

  expect(pickMain([newer, lower, older], null)).toBe(older);
});

test("the lower entry id breaks a score and creation-time tie", () => {
  const first = candidate(9, "first", 3, 100);
  const second = candidate(2, "second", 3, 100);

  expect(pickMain([first, second], null)).toBe(second);
});

test("the current picture is kept while it still has the top score", () => {
  const current = candidate(5, "current", 10, 400);
  const older = candidate(1, "older", 10, 100);

  expect(pickMain([older, current], "current")).toBe(current);
});

test("a current picture below the top score is replaced", () => {
  const current = candidate(5, "current", 9, 100);
  const top = candidate(1, "top", 10, 400);

  expect(pickMain([current, top], "current")).toBe(top);
});

test("a current picture that is no longer a candidate is replaced", () => {
  const top = candidate(1, "top", 10, 400);
  const other = candidate(2, "other", 10, 500);

  expect(pickMain([other, top], "removed")).toBe(top);
});

test("one candidate is chosen without needing a current picture", () => {
  const only = candidate(1, "only", -2, 100);

  expect(pickMain([only], null)).toBe(only);
});
