import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { AuthContext } from "../lib";
import type { Me } from "../../shared/auth";
import { LOCALE_NAMES, LOCALES } from "../../shared/i18n/core";

mock.module("@astryxdesign/core/DropdownMenu", () => ({
  DropdownMenu: ({
    renderTrigger,
    children,
  }: {
    renderTrigger: (props: ButtonHTMLAttributes<HTMLButtonElement>) => ReactNode;
    children: ReactNode;
  }) => (
    <div>
      {renderTrigger({ "aria-haspopup": "menu", "aria-expanded": false })}
      <div className="menu-items">{children}</div>
    </div>
  ),
  DropdownMenuItem: ({ label, className }: { label: string; className?: string }) => (
    <span className={className}>{label}</span>
  ),
}));

let action: { busy: boolean; note: ReactNode; run: (fn: () => Promise<void>) => Promise<void> } = {
  busy: false,
  note: null,
  run: async (fn) => fn(),
};

mock.module("./base", () => ({ useAction: () => action }));

(globalThis as unknown as Record<string, unknown>).localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

const { LanguageMenu } = await import("./language-picker");

const render = (me: Me | null = null) =>
  load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me, setMe: () => {}, refresh: () => {} }}>
        <LanguageMenu />
      </AuthContext.Provider>
    )
  );

test("a guest gets automatic language plus every locale", () => {
  const $ = render();
  expect($("button").attr("aria-label")).toBe("Language");
  expect($("button").text()).toBe(LOCALE_NAMES.en);
  expect($(".menu-items span").length).toBe(LOCALES.length + 1);
  expect($(".menu-items").text()).toContain("Automatic");
  expect($(".language-current").text()).toBe("Automatic");
  expect($("button .flag").length).toBe(1);
});

test("a signed-in listener sees their chosen locale as current", () => {
  const $ = render({ locale: "de" } as Me);
  expect($("button").text()).toBe(LOCALE_NAMES.en);
  expect($(".language-current").text()).toBe(LOCALE_NAMES.de);
  expect($(".menu-items").text()).toContain(LOCALE_NAMES.ja);
});

test("an unset account locale falls back to automatic", () => {
  const $ = render({ locale: "" } as Me);
  expect($(".language-current").text()).toBe("Automatic");
});

test("a busy action disables the trigger and shows its note", () => {
  action = { busy: true, note: <p role="status">Saved</p>, run: async (fn) => fn() };
  const $ = render();
  expect($("button").is("[disabled]")).toBe(true);
  expect($('[role="status"]').text()).toBe("Saved");
});
