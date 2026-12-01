import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { registerPwa } from "./pwa";

type LoadListener = () => void;

let register: ReturnType<typeof mock>;
let postMessage: ReturnType<typeof mock>;
let ready: Promise<{ active: { postMessage: (message: unknown) => void } | null }>;
let listeners: Map<string, LoadListener>;
let workerListeners: Map<string, LoadListener>;
let consoleError: ReturnType<typeof spyOn> | undefined;

beforeEach(() => {
  consoleError?.mockRestore();
  consoleError = undefined;
  register = mock(async () => ({}));
  postMessage = mock();
  ready = Promise.resolve({ active: { postMessage } });
  listeners = new Map();
  workerListeners = new Map();
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      serviceWorker: {
        register,
        ready,
        controller: { postMessage },
        addEventListener: (event: string, listener: LoadListener) => workerListeners.set(event, listener),
      },
    },
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      isSecureContext: true,
      addEventListener: (event: string, listener: LoadListener) => listeners.set(event, listener),
    },
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { readyState: "complete" },
  });
});

test("registers the service worker on a secure page and sends it the locale", async () => {
  registerPwa();
  expect(register).toHaveBeenCalledWith("/sw.js", { scope: "/", updateViaCache: "none" });
  await Promise.resolve();
  await Promise.resolve();
  expect(postMessage).toHaveBeenCalledWith({ offlineLocale: "en" });
});

test("waits for the page load before registering", async () => {
  Object.defineProperty(globalThis, "document", { configurable: true, value: { readyState: "loading" } });
  registerPwa();
  expect(register).not.toHaveBeenCalled();
  expect(listeners.has("load")).toBe(true);

  listeners.get("load")?.();
  expect(register).toHaveBeenCalledTimes(1);
});

test("sends the locale when a new service worker takes control", () => {
  registerPwa();
  expect(workerListeners.has("controllerchange")).toBe(true);
  workerListeners.get("controllerchange")?.();
  expect(postMessage).toHaveBeenCalledWith({ offlineLocale: "en" });
});

test("does nothing without service worker support or a secure context", () => {
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
  registerPwa();
  expect(listeners.size).toBe(0);

  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { isSecureContext: false, addEventListener: mock() },
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { serviceWorker: { register, ready } },
  });
  registerPwa();
  expect(register).not.toHaveBeenCalled();
});

test("a registration failure is logged without breaking the load", async () => {
  consoleError = spyOn(console, "error").mockImplementation(() => {});
  register.mockRejectedValueOnce(new Error("offline"));
  registerPwa();
  await Promise.resolve();
  await Promise.resolve();
  expect(consoleError).toHaveBeenCalled();
});

afterEach(() => {
  consoleError?.mockRestore();
  consoleError = undefined;
});
