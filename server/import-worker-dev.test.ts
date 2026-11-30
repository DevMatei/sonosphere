import { beforeEach, expect, mock, test } from "bun:test";
import { IMPORT_WORKER_PATH } from "../shared/import-worker";

const state = {
  calls: [] as boolean[],
  code: "self.onmessage = () => {};" as string | Error,
};

mock.module("../scripts/import-worker", () => ({
  buildImportWorker: async (production: boolean) => {
    state.calls.push(production);
    if (state.code instanceof Error) throw state.code;
    return state.code;
  },
}));

const { importWorkerRoutes } = await import(`./import-worker-dev.ts?test=${crypto.randomUUID()}`);

beforeEach(() => {
  state.calls = [];
  state.code = "self.onmessage = () => {};";
});

test("serves the development import worker bundle without caching", async () => {
  const response = await importWorkerRoutes[IMPORT_WORKER_PATH as keyof typeof importWorkerRoutes]!();

  expect(state.calls).toEqual([false]);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/javascript");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.text()).toBe("self.onmessage = () => {};");
});

test("propagates a build failure", async () => {
  const error = new Error("build failed");
  state.code = error;
  await expect(importWorkerRoutes[IMPORT_WORKER_PATH as keyof typeof importWorkerRoutes]!()).rejects.toBe(error);
  expect(state.calls).toEqual([false]);
});
