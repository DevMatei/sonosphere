import { expect, test } from "bun:test";
import { writableFeedbackScore } from "./feedback";

test("only neutral and love feedback can be written", () => {
  expect(writableFeedbackScore(1)).toBe(true);
  expect(writableFeedbackScore(0)).toBe(true);
  expect(writableFeedbackScore(-1)).toBe(false);
});
