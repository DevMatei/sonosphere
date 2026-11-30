import { expect, mock, test } from "bun:test";

mock.module("../db/client", () => ({
  db: {},
  transact: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn({}),
}));

const { HttpError } = await import("../http");
const policy = await import("./username-policy");
const checkUsername: (name: unknown, shortest?: number) => asserts name is string = policy.checkUsername;

test("usernames start with a letter and fit the length limit", () => {
  expect(policy.fitsUsername("abc")).toBe(true);
  expect(policy.fitsUsername("A_1-b")).toBe(true);
  expect(policy.fitsUsername("a".repeat(15))).toBe(true);
  expect(policy.fitsUsername("a".repeat(16))).toBe(false);
  expect(policy.fitsUsername("ab")).toBe(false);
  expect(policy.fitsUsername("1abc")).toBe(false);
  expect(policy.fitsUsername("_abc")).toBe(false);
  expect(policy.fitsUsername("ab c")).toBe(false);
  expect(policy.fitsUsername("ab.c")).toBe(false);
  expect(policy.fitsUsername("ébc")).toBe(false);
});

test("the shortest length is configurable", () => {
  expect(policy.fitsUsername("a", 1)).toBe(true);
  expect(policy.fitsUsername("ab", 3)).toBe(false);
  expect(policy.fitsUsername("ab", 2)).toBe(true);
});

test("checkUsername rejects non-strings and too-short names with the minimum in the message", () => {
  for (const value of [undefined, null, 7, {}, ["abc"]]) {
    expect(() => checkUsername(value)).toThrow(HttpError);
  }
  try {
    checkUsername("ab", 4);
    throw new Error("expected a rejection");
  } catch (error) {
    expect(error).toBeInstanceOf(HttpError);
    expect((error as InstanceType<typeof HttpError>).status).toBe(400);
    expect((error as InstanceType<typeof HttpError>).key).toBe("invalidUsername");
    expect((error as InstanceType<typeof HttpError>).params).toEqual({ min: 4 });
  }
});

test("checkUsername accepts a valid name", () => {
  expect(() => checkUsername("valid_name")).not.toThrow();
});

test("a change can be undone within its reservation and only once", () => {
  const change = { isUndo: false, undoneAt: null, releasedAt: null, reservedUntil: 200 };
  expect(policy.canUndoUsername(change, 100)).toBe(true);
  expect(policy.canUndoUsername(change, 200)).toBe(false);
  expect(policy.canUndoUsername({ ...change, isUndo: true }, 100)).toBe(false);
  expect(policy.canUndoUsername({ ...change, undoneAt: 1 }, 100)).toBe(false);
  expect(policy.canUndoUsername({ ...change, releasedAt: 1 }, 100)).toBe(false);
  expect(policy.canUndoUsername(null, 100)).toBe(false);
});

test("cool-down and reservation last a week and two weeks", () => {
  expect(policy.USERNAME_COOLDOWN).toBe(7 * 86_400);
  expect(policy.USERNAME_RESERVATION).toBe(14 * 86_400);
});
