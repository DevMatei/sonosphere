import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { isFailedBuildLink, isStaleBuild, recoverAsset } from "./asset-recovery";

let storage: Map<string, string>;
let reloads: number;
const loadedAt = 1_700_000_000_000;

class FakeLinkElement {
  href: string;
  relList: { contains: (rel: string) => boolean };
  constructor(href: string, rels: string[] = []) {
    this.href = href;
    this.relList = { contains: (rel: string) => rels.includes(rel) };
  }
}

function errorEvent(target: unknown, type = "error") {
  const event = new Event(type);
  Object.defineProperty(event, "target", { value: target });
  return event;
}

beforeEach(() => {
  storage = new Map();
  reloads = 0;
  setSystemTime(new Date(loadedAt));
  (globalThis as { __spinAssetReload?: boolean }).__spinAssetReload = false;
  Object.defineProperty(globalThis, "HTMLLinkElement", { value: FakeLinkElement, configurable: true });
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: { href: "https://sonosphere.fm/music/artist", origin: "https://sonosphere.fm", reload: () => reloads++ },
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { onLine: true },
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
  });
});

afterEach(() => setSystemTime());

test("recognizes stale build failures", () => {
  expect(isStaleBuild(new Error("Failed to fetch dynamically imported module: /assets/x.js"))).toBe(true);
  expect(isStaleBuild("Loading chunk 12 failed")).toBe(true);
  expect(isStaleBuild("error loading dynamically imported module")).toBe(true);
  expect(isStaleBuild("Importing a module script failed.")).toBe(true);
  expect(isStaleBuild(new Error("NetworkError when attempting to fetch resource"))).toBe(false);
  expect(isStaleBuild(undefined)).toBe(false);
});

test("only treats same-origin build stylesheet and modulepreload errors as recoverable", () => {
  const stylesheet = new FakeLinkElement("https://sonosphere.fm/assets/app.css", ["stylesheet"]);
  expect(isFailedBuildLink(errorEvent(stylesheet))).toBe(true);

  const preload = new FakeLinkElement("https://sonosphere.fm/assets/app.js", ["modulepreload"]);
  expect(isFailedBuildLink(errorEvent(preload))).toBe(true);

  const otherAsset = new FakeLinkElement("https://sonosphere.fm/logo.png", ["stylesheet"]);
  expect(isFailedBuildLink(errorEvent(otherAsset))).toBe(false);

  const external = new FakeLinkElement("https://cdn.example.com/assets/app.css", ["stylesheet"]);
  expect(isFailedBuildLink(errorEvent(external))).toBe(false);

  const notCss = new FakeLinkElement("https://sonosphere.fm/assets/app.css", ["preload"]);
  expect(isFailedBuildLink(errorEvent(notCss))).toBe(false);

  const wrongEvent = errorEvent(stylesheet, "load");
  expect(isFailedBuildLink(wrongEvent)).toBe(false);
  expect(isFailedBuildLink(errorEvent({}))).toBe(false);
  expect(isFailedBuildLink("nope")).toBe(false);
});

test("reloads once per page even if the cooldown expires", async () => {
  recoverAsset();
  expect(storage.get("stale-build-reload")).toBe(String(loadedAt));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(reloads).toBe(1);

  setSystemTime(new Date(loadedAt + 30_000));
  recoverAsset();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(reloads).toBe(1);
  expect(storage.get("stale-build-reload")).toBe(String(loadedAt));
});

test("skips the reload while offline", async () => {
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: false } });
  recoverAsset();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(reloads).toBe(0);
  expect(storage.size).toBe(0);
});

test("a fresh page can recover once the saved reload is 30 seconds old", async () => {
  storage.set("stale-build-reload", String(loadedAt));
  setSystemTime(new Date(loadedAt + 29_999));
  recoverAsset();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(reloads).toBe(0);
  expect(storage.get("stale-build-reload")).toBe(String(loadedAt));

  setSystemTime(new Date(loadedAt + 30_000));
  recoverAsset();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(reloads).toBe(1);
  expect(storage.get("stale-build-reload")).toBe(String(loadedAt + 30_000));
});

test("gives up when session storage is unavailable", async () => {
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {},
    },
  });
  recoverAsset();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(reloads).toBe(0);
  expect((globalThis as { __spinAssetReload?: boolean }).__spinAssetReload).toBe(false);
});

test("does not reload without a saved cooldown and can recover once writes work", async () => {
  const session = globalThis.sessionStorage;
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: session.getItem,
      setItem: () => {
        throw new DOMException("Storage is full", "QuotaExceededError");
      },
    },
  });
  recoverAsset();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(reloads).toBe(0);
  expect(storage.size).toBe(0);

  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: session });
  recoverAsset();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(reloads).toBe(1);
  expect(storage.get("stale-build-reload")).toBe(String(loadedAt));
});
