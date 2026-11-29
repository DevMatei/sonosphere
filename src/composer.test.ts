import { expect, test } from "bun:test";
import { clearSentDraft } from "./composer";

test("a successful send clears only the draft that was submitted", () => {
  expect(clearSentDraft("first message", "first message")).toBe("");
  expect(clearSentDraft("new draft", "first message")).toBe("new draft");
});
