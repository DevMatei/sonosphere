import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chosenLocale, loadCatalog, loadLocale, loadNamespaces, locale, switchLocale, t, translator, tx } from "./i18n";
import { featureLoaders, shellLoaders } from "../shared/i18n/client";
import en from "../shared/i18n/en";
import esOnboarding from "../shared/i18n/es/onboarding";
import shell from "../shared/i18n/en/shell";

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

test("startup catalogs omit deferred namespaces in every translated locale", async () => {
  for (const loader of Object.values(shellLoaders)) {
    const { default: catalog } = await loader();
    expect(Object.keys(catalog).sort()).toEqual(["common", "messages", "music", "player", "user"]);
    expect(Object.keys(catalog.music)).toContain("dismiss");
    expect(Object.keys(catalog.messages)).toContain("hudInGroup");
  }
});

test("shell subsets preserve source values and omit route-only user and player strings", async () => {
  for (const [locale, loader] of Object.entries(shellLoaders)) {
    const { default: catalog } = await loader();
    for (const namespace of ["user", "player", "music", "messages"] as const) {
      const { default: source } = await import(`../shared/i18n/${locale}/${namespace}.ts`);
      for (const [key, value] of Object.entries(catalog[namespace])) {
        expect(value).toEqual(source[key]);
      }
      expect(Object.keys(catalog[namespace]).length).toBeLessThan(Object.keys(source).length);
    }
  }
});

test("the shell covers literal keys in eager consumers and shared controls", async () => {
  const files = [
    "main.tsx",
    "banner.tsx",
    "player.tsx",
    "dm.ts",
    "page-metadata.tsx",
    "ui/base.tsx",
    "ui/lists.tsx",
    "ui/hud.tsx",
    "ui/notice.tsx",
    "ui/account-menu.tsx",
    "ui/theme-toggle.tsx",
    "ui/language-picker.tsx",
    "ui/scrobble-menu.tsx",
  ];
  for (const file of files) {
    const source = await Bun.file(new URL(file, import.meta.url)).text();
    for (const [, namespace, key] of source.matchAll(/\bt[x]?\("(common|user|player|music|messages)\.([\w]+)"/g)) {
      expect(key in shell[namespace as keyof typeof shell], `${file}: ${namespace}.${key}`).toBe(true);
    }
  }
});

test("route namespaces load on demand in both English and translated locales", async () => {
  await loadCatalog("es");
  expect(t("onboarding.connectTitle")).toBe("onboarding.connectTitle");
  await loadNamespaces("onboarding");
  expect(t("onboarding.connectTitle")).toBe(esOnboarding.connectTitle);
  await loadCatalog("de");
  expect(t("onboarding.connectTitle")).toBe("onboarding.connectTitle");
  await loadCatalog("en");
  await loadNamespaces("onboarding");
  expect(t("onboarding.connectTitle")).toBe(en.onboarding.connectTitle);
});

test("feature loading deduplicates calls and retries failed chunks with English fallback", async () => {
  await loadCatalog("es");
  const loader = spyOn(featureLoaders.onboarding, "es").mockRejectedValueOnce(new Error("offline"));
  try {
    await Promise.all([loadNamespaces("onboarding"), loadNamespaces("onboarding")]);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(t("onboarding.connectTitle")).toBe(en.onboarding.connectTitle);
    await loadNamespaces("onboarding");
    expect(loader).toHaveBeenCalledTimes(2);
    expect(t("onboarding.connectTitle")).toBe(esOnboarding.connectTitle);
  } finally {
    loader.mockRestore();
  }
});

test("partial feature translations retain per-key English fallback for t and tx", async () => {
  await loadCatalog("es");
  const loader = spyOn(featureLoaders.onboarding, "es").mockResolvedValueOnce({ default: {} } as never);
  try {
    await loadNamespaces("onboarding");
    expect(t("onboarding.connectTitle")).toBe(en.onboarding.connectTitle);
    expect(renderToStaticMarkup(<div>{tx("onboarding.connectTitle", {})}</div>)).toBe(
      `<div>${en.onboarding.connectTitle}</div>`
    );
  } finally {
    loader.mockRestore();
  }
});

test("a stale feature load cannot overwrite a newer catalog for the same locale", async () => {
  await loadCatalog("es");
  let finish!: (value: { default: typeof esOnboarding }) => void;
  const delayed = new Promise<{ default: typeof esOnboarding }>((resolve) => {
    finish = resolve;
  });
  const loader = spyOn(featureLoaders.onboarding, "es").mockReturnValueOnce(delayed);
  try {
    const loading = loadNamespaces("onboarding");
    await Promise.resolve();
    await loadCatalog("en");
    await loadCatalog("es");
    finish({ default: esOnboarding });
    await loading;
    expect(t("onboarding.connectTitle")).toBe("onboarding.connectTitle");
    await loadNamespaces("onboarding");
    expect(t("onboarding.connectTitle")).toBe(esOnboarding.connectTitle);
  } finally {
    loader.mockRestore();
  }
});

test("English route catalogs are deferred and loaded once per catalog revision", async () => {
  await loadCatalog("en");
  const loader = spyOn(featureLoaders.auth, "en");
  try {
    expect(t("auth.logIn")).toBe("auth.logIn");
    await Promise.all([loadNamespaces("auth"), loadNamespaces("auth")]);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(t("auth.logIn")).toBe(en.auth.logIn);
    await loadNamespaces("auth");
    expect(loader).toHaveBeenCalledTimes(1);
  } finally {
    loader.mockRestore();
  }
});

test("shell failure keeps English controls and still allows translated route catalogs", async () => {
  await loadCatalog("es");
  const loader = spyOn(shellLoaders, "de").mockRejectedValueOnce(new Error("offline"));
  try {
    await expect(loadCatalog("de")).rejects.toThrow("offline");
    expect(t("common.done")).toBe(en.common.done);
    await loadNamespaces("onboarding");
    expect(t("onboarding.connectTitle")).not.toBe("onboarding.connectTitle");
  } finally {
    loader.mockRestore();
  }
});

test("failed route extensions preserve translated shared controls", async () => {
  await loadCatalog("es");
  const shared = t("music.dismiss");
  const loader = spyOn(featureLoaders.music, "es").mockRejectedValueOnce(new Error("offline"));
  try {
    await loadNamespaces("music");
    expect(t("music.dismiss")).toBe(shared);
    expect(t("music.noTags")).toBe(en.music.noTags);
  } finally {
    loader.mockRestore();
  }
});
