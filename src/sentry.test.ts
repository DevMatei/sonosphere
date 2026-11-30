import { afterAll, expect, mock, test } from "bun:test";
import type { ErrorInfo } from "react";

const captureReactException = mock();
const init = mock();
const getClient = mock(() => null);
const recoverAsset = mock();
const failedLink = { kind: "failed-link" };

mock.module("@sentry/react", () => ({
  captureReactException,
  init,
  getClient,
  browserTracingIntegration: () => ({ name: "browserTracing" }),
  reactRouterBrowserTracingIntegration: (options: unknown) => ({ name: "router", options }),
}));

mock.module("./asset-recovery", () => ({
  isStaleBuild: (error: unknown) => String(error).includes("stale build"),
  isFailedBuildLink: (error: unknown) => error === failedLink,
  recoverAsset,
}));

Object.defineProperty(globalThis, "location", {
  configurable: true,
  value: { hostname: "sonosphere.fm" },
});
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: { addEventListener: mock() },
});
Object.defineProperty(globalThis, "document", {
  configurable: true,
  value: { readyState: "loading" },
});

const { reportRenderError } = await import("./sentry");

const options = init.mock.calls[0]?.[0] as {
  dsn: string;
  tunnel?: string;
  enabled: boolean;
  environment: string;
  release: string;
  tracesSampleRate: number;
  ignoreErrors: RegExp[];
  integrations: unknown[];
  beforeSend: (event: unknown, hint: { originalException?: unknown }) => unknown;
};

const originalEnv = process.env.NODE_ENV;

afterAll(() => {
  process.env.NODE_ENV = originalEnv;
});

test("initializes Sentry once for the deployed site", () => {
  expect(getClient).toHaveBeenCalled();
  expect(init).toHaveBeenCalledTimes(1);
  expect(options.dsn).toContain("@rustrak.edideaur.works");
  expect(options.tunnel).toBe("/api/diag");
  expect(options.enabled).toBe(true);
  expect(options.environment).toBeTruthy();
  expect(options.release).toBe("dev");
  expect(options.tracesSampleRate).toBe(1);
  expect(options.integrations).toHaveLength(2);
  expect(options.ignoreErrors).toHaveLength(5);
  expect(options.ignoreErrors[0]?.test("__firefox__")).toBe(true);
  expect(options.ignoreErrors[4]?.test("AbortError: signal is aborted without reason")).toBe(true);
  expect(options.ignoreErrors[0]?.test("ordinary error")).toBe(false);
});

test("reports render errors as handled React error-boundary exceptions", () => {
  const error = new Error("render failed");
  const info = { componentStack: "\n at Component" } as ErrorInfo;
  reportRenderError(error, info);
  expect(captureReactException).toHaveBeenCalledWith(error, info, {
    mechanism: { handled: true, type: "auto.function.react.error_boundary" },
  });
});

test("beforeSend drops non-production events", () => {
  process.env.NODE_ENV = "test";
  const event = { exception: { values: [{ value: "stale build" }] } };
  expect(options.beforeSend(event, {})).toBeNull();
  expect(recoverAsset).not.toHaveBeenCalled();
});

test("beforeSend recovers stale build errors instead of reporting them", () => {
  process.env.NODE_ENV = "production";
  const stale = { exception: { values: [{ value: "stale build asset" }] } };
  expect(options.beforeSend(stale, {})).toBeNull();
  expect(recoverAsset).toHaveBeenCalledTimes(1);

  const link = { exception: { values: [{ value: "other" }] } };
  expect(options.beforeSend(link, { originalException: failedLink })).toBeNull();
  expect(recoverAsset).toHaveBeenCalledTimes(2);
});

test("beforeSend keeps ordinary production errors", () => {
  process.env.NODE_ENV = "production";
  const event = { exception: { values: [{ value: "network broke" }] } };
  expect(options.beforeSend(event, { originalException: new Error("network broke") })).toBe(event);
  expect(recoverAsset).toHaveBeenCalledTimes(2);
});
