import { expect, test } from "bun:test";
import { playerStorageKey } from "./player";

test("saved player state is namespaced by account", () => {
  expect(playerStorageKey(7)).toBe("spin:player:7");
  expect(playerStorageKey(8)).toBe("spin:player:8");
  expect(playerStorageKey(null)).toBe("spin:player:guest");
});
