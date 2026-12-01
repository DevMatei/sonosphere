import { expect, mock, test } from "bun:test";

const pending = [1, 2];
const completed: number[] = [];
const claims: number[] = [];

mock.module("./model", () => ({ stale: () => {} }));
mock.module("./repo", () => ({
  scrobbleMark: async () => 1,
  queueChanged: async () => false,
  due: async (limit: number) => {
    claims.push(limit);
    return pending.splice(0, limit).map((id) => ({ kind: "user", id }));
  },
  refreshNorms: async (_kind: string, ids: number[]) => {
    if (ids.includes(1)) await Bun.sleep(250);
  },
  topWeights: async () => [],
  topListeners: async () => new Map(),
  saveNeighbours: async () => {},
  done: async (_kind: string, id: number) => completed.push(id),
}));

const { refreshTaste } = await import("./worker");

test("an expensive oldest item completes without claiming the next item prematurely", async () => {
  expect(await refreshTaste(200)).toBe(true);
  expect(completed).toEqual([1]);
  expect(claims).toEqual([1]);
  expect(await refreshTaste(200)).toBe(false);
  expect(completed).toEqual([1, 2]);
});
