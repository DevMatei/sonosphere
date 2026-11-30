import { beforeEach, expect, test } from "bun:test";
import { applyTheme, changeTheme } from "./theme";

const attrs = new Map<string, string>();
const storage = new Map<string, string>();
let systemDark = false;
let reducedMotion = false;
let transitions = 0;

function documentElement() {
  return {
    setAttribute: (name: string, value: string) => attrs.set(name, value),
    removeAttribute: (name: string) => attrs.delete(name),
    getAttribute: (name: string) => attrs.get(name) ?? null,
  };
}

beforeEach(() => {
  attrs.clear();
  storage.clear();
  systemDark = false;
  reducedMotion = false;
  transitions = 0;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { documentElement: documentElement() },
  });
  Object.defineProperty(globalThis, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: query.includes("prefers-color-scheme: dark") ? systemDark : reducedMotion,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  });
});

test("applyTheme writes the attribute and the stored preference", () => {
  applyTheme("dark");
  expect(attrs.get("data-scheme")).toBe("dark");
  expect(storage.get("spin.theme")).toBe("dark");

  applyTheme("light");
  expect(attrs.get("data-scheme")).toBe("light");
  expect(storage.get("spin.theme")).toBe("light");
});

test("system clears both the attribute and the stored preference", () => {
  applyTheme("dark");
  applyTheme("system");
  expect(attrs.has("data-scheme")).toBe(false);
  expect(storage.has("spin.theme")).toBe(false);
});

test("applyTheme still applies when storage is unavailable", () => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    },
  });
  expect(() => applyTheme("dark")).not.toThrow();
  expect(attrs.get("data-scheme")).toBe("dark");
  expect(() => applyTheme("system")).not.toThrow();
  expect(attrs.has("data-scheme")).toBe(false);
});

test("changeTheme applies immediately without a view transition", async () => {
  let updates = 0;
  await changeTheme("dark", () => updates++);
  expect(updates).toBe(1);
  expect(attrs.get("data-scheme")).toBe("dark");
  expect(storage.get("spin.theme")).toBe("dark");
});

test("changeTheme uses a view transition when the light or dark result changes", async () => {
  applyTheme("light");
  let updates = 0;
  Object.defineProperty(document, "startViewTransition", {
    configurable: true,
    value: (update: () => void) => {
      transitions++;
      update();
      return { updateCallbackDone: Promise.resolve(), ready: Promise.resolve(), finished: Promise.resolve() };
    },
  });

  await changeTheme("dark", () => updates++);
  expect(transitions).toBe(1);
  expect(updates).toBe(1);
  expect(attrs.get("data-scheme")).toBe("dark");
});

test("changeTheme skips the transition for reduced motion or an unchanged light/dark result", async () => {
  applyTheme("light");
  reducedMotion = true;
  Object.defineProperty(document, "startViewTransition", {
    configurable: true,
    value: () => {
      transitions++;
      return { updateCallbackDone: Promise.resolve() };
    },
  });
  await changeTheme("dark");
  expect(transitions).toBe(0);

  reducedMotion = false;
  await changeTheme("dark");
  expect(transitions).toBe(0);

  systemDark = true;
  applyTheme("system");
  await changeTheme("dark");
  expect(transitions).toBe(0);
});
