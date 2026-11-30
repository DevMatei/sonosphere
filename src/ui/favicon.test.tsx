import { afterAll, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Favicon } from "./favicon";
import { setupDom, teardownDom } from "./test-dom";

type Observer = { callback: () => void; disconnect: ReturnType<typeof mock>; observe: ReturnType<typeof mock> };

let root: Root | null = null;

async function mount() {
  const { document } = setupDom();
  const observers: Observer[] = [];
  class MutationObserver {
    callback: () => void = () => {};
    observe = mock();
    disconnect = mock();
    constructor(callback: () => void) {
      this.callback = callback;
      observers.push(this);
    }
  }
  const media = {
    matches: false,
    listeners: new Set<() => void>(),
    addEventListener: mock((_: string, listener: () => void) => media.listeners.add(listener)),
    removeEventListener: mock((_: string, listener: () => void) => media.listeners.delete(listener)),
  };
  Object.defineProperty(globalThis, "MutationObserver", { configurable: true, value: MutationObserver });
  Object.defineProperty(globalThis, "matchMedia", { configurable: true, value: () => media });
  root = createRoot(document.getElementById("root")!);
  await act(async () => root!.render(<Favicon />));
  return { document, observers, media };
}

async function cleanup() {
  await act(async () => root?.unmount());
  root = null;
}

const icon = (document: Document) => document.querySelector<HTMLLinkElement>('link[rel="icon"]')!;
const svgOf = (href: string) => decodeURIComponent(href.slice("data:image/svg+xml,".length));

test("installs a light favicon and follows theme attributes", async () => {
  const { document, observers, media } = await mount();
  document.documentElement.dataset.scheme = "light";
  observers[0].callback();
  const link = icon(document);
  expect(link).not.toBeNull();
  expect(svgOf(link.href)).toContain("fill='#2438d6'");
  expect(observers[0].observe).toHaveBeenCalledWith(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-scheme", "data-profile-shell", "style"],
  });
  expect(media.addEventListener).toHaveBeenCalledWith("change", expect.any(Function));

  document.documentElement.dataset.scheme = "dark";
  observers[0].callback();
  expect(svgOf(link.href)).toContain("fill='#101114'");

  media.listeners.forEach((listener) => listener());
  expect(svgOf(link.href)).toContain("fill='#101114'");

  await cleanup();
  expect(observers[0].disconnect).toHaveBeenCalledTimes(1);
  expect(media.removeEventListener).toHaveBeenCalledWith("change", expect.any(Function));
});

test("uses the profile accent for a custom profile shell", async () => {
  const { document, observers } = await mount();
  document.documentElement.dataset.profileShell = "custom";
  Object.defineProperty(document.documentElement, "style", {
    configurable: true,
    value: { getPropertyValue: () => " #ffcf33 " },
  });
  observers[0].callback();
  const link = icon(document);
  expect(svgOf(link.href)).toContain("fill='#ffcf33'");

  document.documentElement.dataset.profileShell = "default";
  document.documentElement.dataset.scheme = "dark";
  observers[0].callback();
  expect(svgOf(link.href)).toContain("fill='#101114'");
  await cleanup();
});

test("creates the icon link when the document has none", async () => {
  const { document } = await mount();
  expect(icon(document).rel).toBe("icon");
  expect(document.head.querySelectorAll('link[rel="icon"]').length).toBe(1);
  await cleanup();
});

test("does not rewrite an unchanged href", async () => {
  const { document, observers, media } = await mount();
  document.documentElement.dataset.scheme = "light";
  observers[0].callback();
  const link = icon(document);
  const href = link.href;
  const setAttribute = mock(link.setAttribute.bind(link));
  link.setAttribute = setAttribute;
  observers[0].callback();
  media.listeners.forEach((listener) => listener());
  expect(setAttribute).not.toHaveBeenCalled();
  expect(link.href).toBe(href);
  await cleanup();
});

test("follows the system colour scheme when no explicit scheme is set", async () => {
  const first = await mount();
  first.document.documentElement.dataset.scheme = "";
  first.observers[0].callback();
  const dark = {
    matches: true,
    listeners: new Set<() => void>(),
    addEventListener: mock((_: string, listener: () => void) => dark.listeners.add(listener)),
    removeEventListener: mock(),
  };
  Object.defineProperty(globalThis, "matchMedia", { configurable: true, value: () => dark });
  first.observers[0].callback();
  expect(svgOf(icon(first.document).href)).toContain("fill='#101114'");
  await cleanup();
});

afterAll(teardownDom);
