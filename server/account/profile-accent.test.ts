import { expect, mock, test } from "bun:test";

mock.module("../db/client", () => ({
  db: {},
  transact: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn({}),
}));

const { HttpError } = await import("../http");
const { profileColors } = await import("./profile-accent");

const statusOf = (run: () => unknown) => {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof HttpError ? { status: error.status, key: error.key } : { status: "other", key: "" };
  }
};

test("accents are lowercased and an absent second accent is kept", () => {
  expect(profileColors("#AABBCC", undefined)).toEqual({ profileAccent: "#aabbcc", profileAccentEnd: undefined });
  expect(profileColors("#AABBCC", "#DDEEFF")).toEqual({ profileAccent: "#aabbcc", profileAccentEnd: "#ddeeff" });
  expect(profileColors(undefined, null)).toEqual({ profileAccent: undefined, profileAccentEnd: null });
  expect(profileColors(null, null)).toEqual({ profileAccent: null, profileAccentEnd: null });
});

test("an invalid accent is refused", () => {
  expect(statusOf(() => profileColors("red", undefined))).toEqual({ status: 400, key: "invalidAccent" });
  expect(statusOf(() => profileColors("#12345", null))).toEqual({ status: 400, key: "invalidAccent" });
  expect(statusOf(() => profileColors(7, null))).toEqual({ status: 400, key: "invalidAccent" });
});

test("an invalid second accent is refused separately", () => {
  expect(statusOf(() => profileColors("#aabbcc", "nope"))).toEqual({ status: 400, key: "invalidSecondAccent" });
});

test("a second accent needs a first one", () => {
  expect(statusOf(() => profileColors(null, "#aabbcc"))).toEqual({
    status: 400,
    key: "chooseAccentBeforeAddingSecond",
  });
  expect(statusOf(() => profileColors(null, undefined))).toEqual({
    status: 400,
    key: "chooseAccentBeforeAddingSecond",
  });
});
