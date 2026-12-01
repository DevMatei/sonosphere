import "../test-i18n";
import { afterEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";

let opened: ((open: boolean) => void) | undefined;

mock.module("@astryxdesign/core/DropdownMenu", () => ({
  DropdownMenu: ({
    button,
    children,
    onOpenChange,
  }: {
    button: { label: string; children: ReactNode };
    children: ReactNode;
    onOpenChange?: (open: boolean) => void;
  }) => {
    opened = onOpenChange;
    return (
      <div>
        <button type="button" aria-label={button.label}>
          {button.children}
        </button>
        <div className="menu-items">{children}</div>
      </div>
    );
  },
  DropdownMenuItem: ({ label, href, isDisabled }: { label: string; href?: string; isDisabled?: boolean }) =>
    href ? (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {label}
      </a>
    ) : (
      <span aria-disabled={isDisabled}>{label}</span>
    ),
}));

const { OpenIn } = await import("./track-links");
const { BrandIcon } = await import("./profile-link-icon");

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  opened = undefined;
});

test("links are requested once, lazily, when the menu opens", async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(JSON.stringify({ spotify: "https://open.spotify.com/track/x" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  renderToStaticMarkup(<OpenIn artist="Lazy Artist" title="Lazy Track" />);
  expect(calls).toEqual([]);
  opened?.(true);
  opened?.(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(calls).toEqual(["/api/track/links?artist=Lazy+Artist&track=Lazy+Track"]);
});

test("offers an open-in menu and says links are still loading", () => {
  const $ = load(renderToStaticMarkup(<OpenIn artist="Artist" title="Track" />));
  expect($("button").attr("aria-label")).toBe("Open in");
  expect($("button svg").length).toBe(1);
  expect($(".menu-items").text()).toBe("Finding song links…");
  expect($(".menu-items a").length).toBe(0);
});

test("brand icons paint the supplied brand color", () => {
  const $ = load(renderToStaticMarkup(<BrandIcon brand="spotify" color="#1ed760" />));
  expect($("svg").attr("aria-hidden")).toBe("true");
  expect($("svg").attr("fill")).toBe("#1ed760");
  expect($("path").attr("d")).toBeTruthy();
  expect($("svg").attr("viewBox")).toBe("0 0 24 24");
});
