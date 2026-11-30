import { Fragment, type ReactNode } from "react";
import en from "../shared/i18n/en";
import { sessionCatalog } from "../shared/i18n/sessions";
import { creditsCatalog } from "../shared/i18n/credits";
import { featureCatalog, type FeatureKey } from "../shared/i18n/features";
import {
  format,
  isLocale,
  lookup,
  matchLocale,
  pick,
  RTL,
  type Catalog,
  type Key,
  type Locale,
  type Namespace,
  type Params,
} from "../shared/i18n/core";
import { logger } from "../shared/log";

const log = logger("i18n");
const KEY = "spin.locale";
let current: Locale = "en";

export const locale = () => current;

export function chosenLocale(): Locale | "" {
  try {
    const v = localStorage.getItem(KEY);
    return isLocale(v) ? v : "";
  } catch (e) {
    log.debug("could not read locale preference", { error: e });
    return "";
  }
}

/** "" follows the browser. Reloads so every string, date and number is drawn in the new language. */
export function switchLocale(next: Locale | "") {
  try {
    if (next) localStorage.setItem(KEY, next);
    else localStorage.removeItem(KEY);
  } catch (e) {
    log.debug("could not save locale preference", { locale: next, error: e });
  }
  location.reload();
}

type Loaders<D> = Record<Exclude<Locale, "en">, () => Promise<{ default: Catalog<D> }>>;

export function translator<D extends Record<string, Namespace>>(base: D, loaders: Loaders<D>) {
  let dict: Record<string, Partial<Namespace>> = base;
  const entry = (key: string) => lookup(dict, key) ?? lookup(base, key) ?? key;
  return {
    t: (key: Key<D>, params?: Params) => format(current, entry(key), params),
    /** Like t, with elements allowed as params. */
    tx: (key: Key<D>, params: Record<string, ReactNode>) => {
      const text = pick(current, entry(key), params.count);
      return text.split(/\{(\w+)\}/g).map((part, i) => {
        if (i % 2 === 0) return part;
        const value = params[part];
        return (
          <Fragment key={i}>
            {typeof value === "number" && part === "count" ? value.toLocaleString(current) : (value ?? `{${part}}`)}
          </Fragment>
        );
      });
    },
    load: async () => {
      dict = current === "en" ? base : (await loaders[current]()).default;
    },
  };
}

const main = translator(en, {
  es: () => import("../shared/i18n/es/index"),
  de: () => import("../shared/i18n/de/index"),
  ro: () => import("../shared/i18n/ro/index"),
  lv: () => import("../shared/i18n/lv/index"),
  fr: () => import("../shared/i18n/fr/index"),
  ja: () => import("../shared/i18n/ja/index"),
  ko: () => import("../shared/i18n/ko/index"),
  pt: () => import("../shared/i18n/pt/index"),
  pl: () => import("../shared/i18n/pl/index"),
  ru: () => import("../shared/i18n/ru/index"),
  it: () => import("../shared/i18n/it/index"),
  id: () => import("../shared/i18n/id/index"),
  tr: () => import("../shared/i18n/tr/index"),
  sv: () => import("../shared/i18n/sv/index"),
  uk: () => import("../shared/i18n/uk/index"),
  he: () => import("../shared/i18n/he/index"),
  ar: () => import("../shared/i18n/ar/index"),
  "zh-Hans": () => import("../shared/i18n/zh-Hans/index"),
});
export const { tx } = main;
export type MessageKey =
  | Key<typeof en>
  | `features.${FeatureKey}`
  | `sessions.${keyof ReturnType<typeof sessionCatalog>}`
  | `credits.${keyof ReturnType<typeof creditsCatalog>}`;
export function t(key: MessageKey, params?: Params) {
  if (key.startsWith("credits."))
    return format(current, creditsCatalog(current)[key.slice(8) as keyof ReturnType<typeof creditsCatalog>], params);
  if (key.startsWith("sessions."))
    return format(current, sessionCatalog(current)[key.slice(9) as keyof ReturnType<typeof sessionCatalog>], params);
  if (key.startsWith("features.")) return format(current, featureCatalog(current)[key.slice(9) as FeatureKey], params);
  return main.t(key as Key<typeof en>, params);
}

/** A signed-in account's choice wins, then this browser's, then the browser's own languages. */
export async function loadLocale(account?: Locale | "") {
  const next = account || chosenLocale() || matchLocale(navigator.languages);
  document.documentElement.lang = next;
  document.documentElement.dir = RTL.has(next) ? "rtl" : "ltr";
  await loadCatalog(next);
}

export async function loadCatalog(next: Locale) {
  current = next;
  await main.load();
}
