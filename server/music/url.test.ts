import { beforeEach, expect, mock, test } from "bun:test";

const state = { calls: 0, fail: false };

mock.module("node:dns/promises", () => ({
  lookup: async () => {
    state.calls++;
    if (state.fail) throw new Error("no dns");
    return [{ address: "203.0.113.5", family: 4 }];
  },
}));

const { resolveHost } = await import("./url");

beforeEach(() => {
  state.calls = 0;
});

test("resolves a hostname once and reuses the addresses briefly", async () => {
  const first = await resolveHost("Music.Example");
  const second = await resolveHost("music.example");

  expect(first).toEqual(second);
  expect(second).toEqual({ state: "ok", addresses: [{ address: "203.0.113.5", family: 4 }] });
  expect(state.calls).toBe(1);
});

test("keeps IP literals off the resolver", async () => {
  const resolved = await resolveHost("203.0.113.9");

  expect(resolved).toEqual({ state: "ok", addresses: [{ address: "203.0.113.9", family: 4 }] });
  expect(state.calls).toBe(0);
});
