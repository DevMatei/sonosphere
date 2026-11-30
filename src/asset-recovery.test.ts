import { beforeEach, expect, test } from "bun:test";
import { isFailedBuildLink, isStaleBuild, recoverAsset } from "./asset-recovery";

let storage: Map<string, string>;
let reloads: number;
let online: boolean;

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
  online = true;
  (globalThis as { __spinAssetReload?: boolean }).__spinAssetReload = false;
  Object.defineProperty(globalThis, "HTMLLinkElement", { value: FakeLinkElement, configurable: true });
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: { href: "https://sonosphere.fm/music/artist", origin: "https://sonosphere.fm", reload: () => reloads++ },
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { onLine: online },
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
  });
});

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

test("reloads once for a stale asset and remembers the reload time", async () => {
  recoverAsset();
  expect(storage.has("stale-build-reload")).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(reloads).toBe(1);

  recoverAsset();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(reloads).toBe(1);
});

test("skips the reload while offline", async () => {
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: false } });
  recoverAsset();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(reloads).toBe(0);
  expect(storage.size).toBe(0);
});

test("does not reload again within the cooldown window", async () => {
  storage.set("stale-build-reload", String(Date.now()));
  recoverAsset();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(reloads).toBe(0);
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
