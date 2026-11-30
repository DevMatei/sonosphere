import { expect, test } from "bun:test";
import { safeNext, UNVERIFIED_DAYS } from "./auth";

test("keeps local paths with their query and hash", () => {
  expect(safeNext("/settings")).toBe("/settings");
  expect(safeNext("/user/alice?tab=tracks#top")).toBe("/user/alice?tab=tracks#top");
  expect(safeNext("/?q=1")).toBe("/?q=1");
});

test("normalises paths through the URL parser", () => {
  expect(safeNext("/a b?x=a b#h h")).toBe("/a%20b?x=a%20b#h%20h");
  expect(safeNext("/a/../b")).toBe("/b");
  expect(safeNext("/a/./b")).toBe("/a/b");
  expect(safeNext("/%2e%2e/secret")).toBe("/secret");
  expect(safeNext("/settings?x=1#")).toBe("/settings?x=1");
  expect(safeNext("/settings#")).toBe("/settings");
});

test("falls back to home for non-string input", () => {
  for (const value of [null, undefined, 0, 42, true, {}, [], ["/settings"]]) {
    expect(safeNext(value)).toBe("/");
  }
});

test("falls back to home for relative and absolute URLs", () => {
  for (const value of [
    "",
    "settings",
    "https://evil.test/steal",
    "//evil.test",
    "///evil.test",
    "javascript:alert(1)",
  ]) {
    expect(safeNext(value)).toBe("/");
  }
});

test("rejects backslashes and control characters", () => {
  for (const value of ["/\\evil.test", "/foo\\bar", "/\u0000", "/\u001f", "/\u007f", "/a\u0000b", "/a\tb", "/a\nb"]) {
    expect(safeNext(value)).toBe("/");
  }
  expect(safeNext("/\u0080")).toBe("/%C2%80");
});

test("accepts paths up to 300 characters", () => {
  const longest = `/${"a".repeat(299)}`;
  expect(longest).toHaveLength(300);
  expect(safeNext(longest)).toBe(longest);
  expect(safeNext(`${longest}a`)).toBe("/");
});

test("exposes the unverified grace period", () => {
  expect(UNVERIFIED_DAYS).toBe(14);
});
