import { afterEach, expect, mock, test } from "bun:test";
import * as React from "react";

const updates: unknown[][] = [];
mock.module("react", () => ({
  ...React,
  useState: (value: unknown) => {
    const changes: unknown[] = [];
    updates.push(changes);
    return [value, (next: unknown) => changes.push(next)];
  },
  useRef: (current: unknown) => ({ current }),
}));

const { useAction } = await import("./base");

afterEach(() => {
  updates.length = 0;
});

test("immediate actions become busy before starting and block overlapping saves", async () => {
  const action = useAction({ immediate: true });
  const pending = Promise.withResolvers<string>();
  const save = mock(() => {
    expect(updates[0]).toEqual([true]);
    return pending.promise;
  });
  const first = action.run(save);
  await action.run(save);
  expect(save).toHaveBeenCalledTimes(1);
  pending.resolve("Saved");
  await first;
  expect(updates[0]).toEqual([true, false]);
  expect(updates[2]).toEqual(["Saved"]);
  await action.run(async () => {});
  expect(updates[0]).toEqual([true, false, true, false]);
});

test("failed immediate actions restore controls and expose the error", async () => {
  const action = useAction({ immediate: true });
  await action.run(async () => {
    throw new Error("Could not save");
  });
  expect(updates[0]).toEqual([true, false]);
  expect(updates[1]).toEqual(["Could not save"]);
  await action.run(async () => {});
  expect(updates[0]).toEqual([true, false, true, false]);
});

test("default actions retain delayed busy feedback", async () => {
  const action = useAction();
  await action.run(async () => {
    expect(updates[0]).toEqual([]);
  });
  expect(updates[0]).toEqual([false]);
});
