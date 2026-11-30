import { afterEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { AuthContext } from "../lib";
import type { Me } from "../../shared/auth";

let action: { busy: boolean; note: unknown; run: (fn: () => Promise<void>) => Promise<void> } = {
  busy: false,
  note: null,
  run: async (fn) => fn(),
};

mock.module("./base", () => ({ useAction: () => action }));

const { ThemeToggle } = await import("./theme-toggle");

const globals = globalThis as unknown as Record<string, unknown>;
const original = {
  document: globals.document,
  getComputedStyle: globals.getComputedStyle,
  matchMedia: globals.matchMedia,
};

function scheme(colorScheme: string, preferred = false) {
  globals.document = { documentElement: { colorScheme: "", dataset: {} } };
  globals.getComputedStyle = () => ({ colorScheme });
  globals.matchMedia = () => ({ matches: preferred, addEventListener: () => {}, removeEventListener: () => {} });
}

afterEach(() => {
  globals.document = original.document;
  globals.getComputedStyle = original.getComputedStyle;
  globals.matchMedia = original.matchMedia;
  action = { busy: false, note: null, run: async (fn) => fn() };
});

const render = (me: Me | null = null) =>
  load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me, setMe: () => {}, refresh: () => {} }}>
        <ThemeToggle />
      </AuthContext.Provider>
    )
  );

test("a light page offers switching to dark mode", () => {
  scheme("light");
  const $ = render();
  expect($("button").attr("aria-label")).toBe("Switch to dark mode");
  expect($("button").attr("title")).toBe("Switch to dark mode");
  expect($("button").attr("type")).toBe("button");
  expect($("button").is("[disabled]")).toBe(false);
  expect($(".footer-theme").length).toBe(1);
});

test("a dark page offers switching to light mode", () => {
  scheme("dark");
  const $ = render({ username: "owner", theme: "dark" } as Me);
  expect($("button").attr("aria-label")).toBe("Switch to light mode");
  expect($("button svg").length).toBe(1);
});

test("the browser preference decides when no scheme has been forced", () => {
  scheme("light", true);
  expect(render()("button").attr("aria-label")).toBe("Switch to light mode");
  scheme("light", false);
  expect(render()("button").attr("aria-label")).toBe("Switch to dark mode");
});

test("a busy or failed action disables the control and shows its note", () => {
  scheme("light");
  action = { busy: true, note: <p role="alert">Could not save</p>, run: async (fn) => fn() };
  const $ = render();
  expect($("button").is("[disabled]")).toBe(true);
  expect($('[role="alert"]').text()).toBe("Could not save");
});
