import { afterAll, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ProfileCosmetics } from "./profile-cosmetics";
import { setupDom, teardownDom } from "./test-dom";

let root: Root | null = null;

async function mount(user = { cosmetics: [], showCosmetics: true }, contained = false) {
  const { document } = setupDom();
  const observers: {
    callback: (entries: { isIntersecting: boolean }[]) => void;
    observe: ReturnType<typeof mock>;
    disconnect: ReturnType<typeof mock>;
  }[] = [];
  class IntersectionObserver {
    callback: (entries: { isIntersecting: boolean }[]) => void = () => {};
    observe = mock();
    disconnect = mock();
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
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
  Object.defineProperty(globalThis, "IntersectionObserver", { configurable: true, value: IntersectionObserver });
  Object.defineProperty(globalThis, "matchMedia", { configurable: true, value: () => media });
  root = createRoot(document.getElementById("root")!);
  await act(async () =>
    root!.render(
      <div className="profile-theme">
        <ProfileCosmetics user={user} contained={contained} />
      </div>
    )
  );
  return { document, observers, media };
}

async function cleanup() {
  await act(async () => root?.unmount());
  root = null;
}

test("activates effects only while visible, allowed and not reduced", async () => {
  const { document, observers, media } = await mount();
  const theme = document.querySelector<HTMLElement>(".profile-theme")!;
  const effects = document.querySelector<HTMLElement>(".cos-effects")!;
  expect(effects.getAttribute("aria-hidden")).toBe("true");
  expect(theme.dataset.effectsActive).toBe("off");
  expect(observers[0].observe).toHaveBeenCalledWith(theme);

  await act(async () => observers[0].callback([{ isIntersecting: true }]));
  expect(theme.dataset.effectsActive).toBe("on");

  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(theme.dataset.effectsActive).toBe("off");

  Object.defineProperty(document, "hidden", { configurable: true, value: false });
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(theme.dataset.effectsActive).toBe("on");

  media.matches = true;
  await act(async () => media.listeners.forEach((listener) => listener()));
  expect(theme.dataset.effectsActive).toBe("off");

  await cleanup();
  expect(observers[0].disconnect).toHaveBeenCalledTimes(1);
  expect(media.removeEventListener).toHaveBeenCalledWith("change", expect.any(Function));
  expect(theme.dataset.effectsActive).toBeUndefined();
});

test("stays off when the viewer turned cosmetics off", async () => {
  const { document, observers } = await mount({ cosmetics: [], showCosmetics: false });
  const theme = document.querySelector<HTMLElement>(".profile-theme")!;
  await act(async () => observers[0].callback([{ isIntersecting: true }]));
  expect(theme.dataset.effectsActive).toBe("off");
  await cleanup();
});

test("does nothing outside a profile theme", async () => {
  const { document } = setupDom();
  root = createRoot(document.getElementById("root")!);
  await act(async () => root!.render(<ProfileCosmetics user={{ cosmetics: [] }} />));
  expect(document.querySelector(".cos-effects")).not.toBeNull();
  expect(document.querySelector("[data-effects-active]")).toBeNull();
  await cleanup();
});

test("renders an empty decorative span when nothing is equipped", async () => {
  const { document } = await mount();
  const effects = document.querySelector(".cos-effects")!;
  expect(effects.childElementCount).toBe(0);
  await cleanup();
});

afterAll(teardownDom);
