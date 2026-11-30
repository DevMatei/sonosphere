import { expect, test } from "bun:test";
import { AUTOMATIC_ACTOR, RUN_GAP, sameRun, type AuditRow } from "./admin";

const AT = 1_700_000_000;

const row = (overrides: Partial<AuditRow> = {}): AuditRow => ({
  id: 1,
  actor: "alice",
  action: "cosmetic.grant",
  targetType: "user",
  targetId: 7,
  label: "Vinyl frame",
  subject: null,
  note: "",
  data: {},
  createdAt: AT,
  ...overrides,
});

test("groups the same staff action within the run gap", () => {
  expect(sameRun(row(), row())).toBe(true);
  expect(sameRun(row(), row({ id: 2 }))).toBe(true);
  expect(sameRun(row(), row({ createdAt: AT + RUN_GAP }))).toBe(true);
  expect(sameRun(row(), row({ createdAt: AT - RUN_GAP }))).toBe(true);
});

test("separates actions outside the run gap", () => {
  expect(sameRun(row(), row({ createdAt: AT + RUN_GAP + 1 }))).toBe(false);
  expect(sameRun(row(), row({ createdAt: AT - RUN_GAP - 1 }))).toBe(false);
});

test("requires the actor, action and note to match", () => {
  expect(sameRun(row(), row({ actor: "bob" }))).toBe(false);
  expect(sameRun(row(), row({ action: "cosmetic.revoke" }))).toBe(false);
  expect(sameRun(row({ note: "gift" }), row({ note: "grant" }))).toBe(false);
});

test("ignores the target and payload of the audited action", () => {
  const changed = row({
    targetType: "track",
    targetId: 99,
    label: "Another label",
    subject: "bob",
    data: { reason: "gift" },
  });
  expect(sameRun(row(), changed)).toBe(true);
});

test("exposes the automatic actor marker", () => {
  expect(AUTOMATIC_ACTOR).toBe("Automatic");
});
