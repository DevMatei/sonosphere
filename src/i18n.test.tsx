import { afterEach, beforeEach, expect, test } from "bun:test";
import { Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chosenLocale, loadCatalog, loadLocale, locale, switchLocale, t, translator, tx } from "./i18n";

const storage = new Map<string, string>();
let reloads = 0;
const root = { lang: "", dir: "" };

function installStorage(overrides: Partial<Storage> = {}) {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      ...overrides,
    },
  });
}

beforeEach(() => {
  storage.clear();
  reloads = 0;
  installStorage();
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: { reload: () => reloads++ },
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { documentElement: root },
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { ...navigator, languages: ["en-US"] },
  });
});

afterEach(async () => {
  await loadCatalog("en");
});

test("formats interpolated and plural messages in the current locale", () => {
  expect(locale()).toBe("en");
  expect(t("common.days", { count: 1 })).toBe("1 day");
  expect(t("common.days", { count: 2 })).toBe("2 days");
  expect(t("common.days", { count: 1234 })).toBe("1,234 days");
  expect(t("common.verifyPrompt", { email: "listener@example.com" })).toContain("listener@example.com");
  expect(t("common.done")).toBe("Done");
});

test("tx keeps elements and localized counts", () => {
  const html = renderToStaticMarkup(
    <div>
      {tx("common.actingAs", {
        user: <strong>Listener</strong>,
        by: "Admin",
      })}{" "}
      {tx("common.days", { count: 3 })}{" "}
      {tx("common.actingAs", {
        user: <Fragment>Listener</Fragment>,
        by: "Admin",
      })}
    </div>
  );
  expect(html).toContain("<strong>Listener</strong>");
  expect(html).toContain("Admin");
  expect(html).toContain("3 days");
});

test("a custom translator falls back to English entries and leaves missing params alone", () => {
  const custom = translator(
    {
      common: {
        hello: "Hello {name}",
        days: { one: "{count} day", other: "{count} days" },
      },
    },
    {} as never
  );
  expect(custom.t("common.hello", { name: "Ada" })).toBe("Hello Ada");
  expect(custom.t("common.days", { count: 2 })).toBe("2 days");
  expect(custom.t("common.hello", {})).toBe("Hello {name}");
  expect(custom.t("common.hello", { name: 7 })).toBe("Hello 7");
  const html = renderToStaticMarkup(<div>{custom.tx("common.hello", { name: <em>Ada</em> })}</div>);
  expect(html).toBe("<div>Hello <em>Ada</em></div>");
});

test("reads a valid stored locale and ignores invalid or unreadable values", () => {
  storage.set("spin.locale", "es");
  expect(chosenLocale()).toBe("es");
  storage.set("spin.locale", "klingon");
  expect(chosenLocale()).toBe("");

  installStorage({
    getItem: () => {
      throw new Error("blocked");
    },
  });
  expect(chosenLocale()).toBe("");
});

test("switching locale stores or clears the preference and reloads", () => {
  switchLocale("fr");
  expect(storage.get("spin.locale")).toBe("fr");
  expect(reloads).toBe(1);

  switchLocale("");
  expect(storage.has("spin.locale")).toBe(false);
  expect(reloads).toBe(2);
});

test("loads the account locale and updates the document direction", async () => {
  await loadLocale("es");
  expect(locale()).toBe("es");
  expect(root.lang).toBe("es");
  expect(root.dir).toBe("ltr");

  await loadLocale("ar");
  expect(root.lang).toBe("ar");
  expect(root.dir).toBe("rtl");
  expect(t("common.done")).not.toBe("Done");
});

test("falls back to the stored or browser locale when the account has none", async () => {
  storage.set("spin.locale", "de");
  await loadLocale("");
  expect(locale()).toBe("de");

  storage.clear();
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { ...navigator, languages: ["pt-BR", "en"] },
  });
  await loadLocale();
  expect(locale()).toBe("pt");
  expect(root.dir).toBe("ltr");
});

test("reloading English restores the default direction", async () => {
  await loadLocale("ar");
  await loadLocale("en");
  expect(locale()).toBe("en");
  expect(root.lang).toBe("en");
  expect(root.dir).toBe("ltr");
});
