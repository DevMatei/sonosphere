import { expect, test } from "bun:test";
import { EMAIL_KINDS, EMAIL_MODES } from "./notifications";

test("lists every notification kind with a unique key and label", () => {
  expect(EMAIL_KINDS.map(([kind]) => kind)).toEqual(["follow", "shout", "comment", "message", "eventChange"]);
  for (const [kind, label] of EMAIL_KINDS) {
    expect(kind).toMatch(/^[a-z][a-zA-Z]*$/);
    expect(label.trim().length).toBeGreaterThan(0);
  }
});

test("lists every email frequency in menu order", () => {
  expect(EMAIL_MODES.map(([mode]) => mode)).toEqual(["instant", "daily", "weekly", "off"]);
  for (const [mode, label] of EMAIL_MODES) {
    expect(mode).toMatch(/^[a-z]+$/);
    expect(label.trim().length).toBeGreaterThan(0);
  }
});
