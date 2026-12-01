import "../test-i18n";
import { afterEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { act, type ReactNode } from "react";
import { setupDom, teardownDom } from "./test-dom";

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

test("opening the menu shows Apple Music at once and adds the other services when they arrive", async () => {
  const { document } = setupDom();
  const { createRoot } = await import("react-dom/client");
  const apple = "https://music.apple.com/us/album/1?i=2";
  const spotify = "https://open.spotify.com/track/x";
  const replies = [
    { appleMusic: apple, pending: true },
    { appleMusic: apple, spotify },
  ];
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return Response.json(replies.shift());
  }) as typeof fetch;
  const root = createRoot(document.getElementById("root")!);
  const links = () => [...document.querySelectorAll(".menu-items a")].map((a) => a.getAttribute("href"));
  try {
    await act(async () => root.render(<OpenIn artist="Lazy Artist" title="Lazy Track" />));
    expect(calls).toEqual([]);

    await act(async () => opened?.(true));
    expect(calls).toEqual(["/api/track/links?artist=Lazy+Artist&track=Lazy+Track"]);
    expect(links()).toEqual([apple]);
    expect(document.querySelector(".menu-items")!.textContent).toContain("Finding song links");

    await act(() => Bun.sleep(800));
    expect(calls).toHaveLength(2);
    expect(links()).toEqual([spotify, apple, expect.stringContaining("youtube.com/results")]);

    await act(async () => opened?.(false));
    await act(async () => opened?.(true));
    expect(calls).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    teardownDom();
  }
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
