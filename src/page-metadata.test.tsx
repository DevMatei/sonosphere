import { beforeEach, expect, mock, test } from "bun:test";
import * as ActualReact from "react";

let current = { pathname: "/", search: "" };
let sharedRef: { current: unknown } | undefined;
let removed = 0;
let selectors: string[] = [];

mock.module("react-router-dom", () => ({
  useLocation: () => current,
}));

mock.module("react", () => ({
  ...ActualReact,
  useLayoutEffect: (effect: () => void) => effect(),
  useRef: (initial: unknown) => (sharedRef ??= { current: initial }),
}));

const { renderToStaticMarkup } = await import("react-dom/server");
const { PageMetadata } = await import("./page-metadata");

function installDocument() {
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      title: "",
      head: {
        querySelectorAll: (selector: string) => {
          selectors.push(selector);
          return [{ remove: () => removed++ }];
        },
      },
    },
  });
}

function render() {
  return renderToStaticMarkup(ActualReact.createElement(PageMetadata));
}

beforeEach(() => {
  current = { pathname: "/", search: "" };
  sharedRef = undefined;
  removed = 0;
  selectors = [];
  installDocument();
});

test("renders nothing", () => {
  expect(render()).toBe("");
});

test("removes server SEO head tags when the route changes", () => {
  expect(render()).toBe("");
  expect(removed).toBe(0);

  current = { pathname: "/music/Artist", search: "" };
  document.title = "Artist | Sonosphere";
  render();
  expect(selectors).toEqual(["[data-seo]"]);
  expect(removed).toBe(1);
  expect(document.title).toBe("Sonosphere");
});

test("reacts to a new search query without resetting the title", () => {
  current = { pathname: "/search", search: "?q=guitar" };
  render();
  document.title = "Guitar | Sonosphere";
  removed = 0;

  current = { pathname: "/search", search: "?q=piano" };
  render();
  expect(removed).toBe(1);
  expect(document.title).toBe("Guitar | Sonosphere");
});

test("repeated renders for the same route leave the head alone", () => {
  current = { pathname: "/charts", search: "" };
  render();
  removed = 0;
  selectors = [];

  render();
  render();
  expect(removed).toBe(0);
  expect(selectors).toEqual([]);
});

test("a non-search route ignores its query string", () => {
  current = { pathname: "/charts", search: "?q=ignored" };
  render();
  document.title = "Charts | Sonosphere";
  removed = 0;

  current = { pathname: "/charts", search: "?q=another" };
  render();
  expect(removed).toBe(0);
  expect(document.title).toBe("Charts | Sonosphere");
});
