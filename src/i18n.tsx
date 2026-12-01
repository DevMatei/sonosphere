import { Fragment, type ReactNode } from "react";
import type en from "../shared/i18n/en";
import shell from "../shared/i18n/en/shell";
import { featureLoaders, shellLoaders, type FeatureNamespace } from "../shared/i18n/client";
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

type Loaders<D> = Record<Exclude<Locale, "en">, () => Promise<{ default: Partial<Catalog<D>> }>>;

export function translator<D extends Record<string, Namespace>>(base: D, loaders: Loaders<D>) {
  let dict: Record<string, Partial<Namespace>> = base;
  let fallback: Record<string, Partial<Namespace>> = base;
  let revision = 0;
  const entry = (key: string) => lookup(dict, key) ?? lookup(fallback, key) ?? key;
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
      const version = ++revision;
      const next = current;
      dict = { ...base };
      fallback = { ...base };
      const loaded = next === "en" ? base : (await loaders[next]()).default;
      if (revision === version && current === next) {
        dict = Object.assign({}, base, loaded);
        fallback = { ...base };
      }
    },
    add: (namespace: string, entries: Namespace, english: Namespace) => {
      dict[namespace] = { ...dict[namespace], ...entries };
      fallback[namespace] = english;
    },
  };
}

const main = translator(shell, shellLoaders);
const pending = new Map<FeatureNamespace, Promise<void>>();
let catalogReady = Promise.resolve();
let revision = 0;

export async function loadNamespaces(...namespaces: FeatureNamespace[]) {
  const next = current;
  const version = revision;
  await catalogReady.catch(() => {});
  if (revision !== version) return;
  await Promise.all(
    namespaces.map((namespace) => {
      let loading = pending.get(namespace);
      if (!loading) {
        const loaders = featureLoaders[namespace];
        loading = loaders
          .en()
          .then(async ({ default: english }) => {
            if (revision !== version) return;
            main.add(namespace, next === "en" ? english : {}, english);
            if (next === "en") return;
            const { default: entries } = await loaders[next]();
            if (revision === version) main.add(namespace, entries, english);
          })
          .catch((error) => {
            if (revision === version) pending.delete(namespace);
            log.warn("could not load feature translations", { locale: next, namespace, error });
          });
        pending.set(namespace, loading);
      }
      return loading;
    })
  );
}
export function tx(key: Key<typeof en>, params: Record<string, ReactNode>) {
  return main.tx(key as Key<typeof shell>, params);
}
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
  return main.t(key as Key<typeof shell>, params);
}

/** A signed-in account's choice wins, then this browser's, then the browser's own languages. */
export async function loadLocale(account?: Locale | "") {
  const next = account || chosenLocale() || matchLocale(navigator.languages);
  document.documentElement.lang = next;
  document.documentElement.dir = RTL.has(next) ? "rtl" : "ltr";
  await loadCatalog(next);
}

export async function loadCatalog(next: Locale) {
  revision++;
  current = next;
  pending.clear();
  catalogReady = main.load();
  await catalogReady;
}
