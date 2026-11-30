import { expect, test } from "bun:test";
import { IMPORT_CHUNK, IMPORT_MAX } from "./imports";

test("import limits support whole chunks", () => {
  expect(IMPORT_MAX).toBe(3_000_000);
  expect(IMPORT_CHUNK).toBe(1_000);
  expect(Number.isInteger(IMPORT_MAX)).toBe(true);
  expect(Number.isInteger(IMPORT_CHUNK)).toBe(true);
  expect(IMPORT_MAX).toBeGreaterThanOrEqual(IMPORT_CHUNK);
  expect(IMPORT_MAX % IMPORT_CHUNK).toBe(0);
});
