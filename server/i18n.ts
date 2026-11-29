import en from "../shared/i18n/en/server";
import enCommon from "../shared/i18n/en/common";
import { featureCatalog } from "../shared/i18n/features";
import es from "../shared/i18n/es/server";
import de from "../shared/i18n/de/server";
import ro from "../shared/i18n/ro/server";
import lv from "../shared/i18n/lv/server";
import fr from "../shared/i18n/fr/server";
import ja from "../shared/i18n/ja/server";
import ko from "../shared/i18n/ko/server";
import pt from "../shared/i18n/pt/server";
import pl from "../shared/i18n/pl/server";
import ru from "../shared/i18n/ru/server";
import it from "../shared/i18n/it/server";
import indonesian from "../shared/i18n/id/server";
import turkish from "../shared/i18n/tr/server";
import sv from "../shared/i18n/sv/server";
import uk from "../shared/i18n/uk/server";
import he from "../shared/i18n/he/server";
import ar from "../shared/i18n/ar/server";
import zhHans from "../shared/i18n/zh-Hans/server";
import {
  acceptLanguage,
  format,
  isLocale,
  lookup,
  type Catalog,
  type Key,
  type Locale,
  type Params,
} from "../shared/i18n/core";

const CATALOGS: Record<Locale, Catalog<typeof en>> = {
  en,
  es,
  de,
  ro,
  lv,
  fr,
  ja,
  ko,
  pt,
  pl,
  ru,
  it,
  id: indonesian,
  tr: turkish,
  sv,
  uk,
  he,
  ar,
  "zh-Hans": zhHans,
};

type FactorError = "invalidTwoFactorCode" | "twoFactorExpired" | "twoFactorAlreadyEnabled";
export type ServerKey = Key<typeof en> | `errors.${FactorError}`;
export type ErrorKey = (keyof typeof en.errors & string) | FactorError;

const commonCatalogs = new Map<Locale, Promise<typeof enCommon>>();
function commonCatalog(locale: Locale): Promise<typeof enCommon> {
  if (locale === "en") return Promise.resolve(enCommon);
  let catalog = commonCatalogs.get(locale);
  if (!catalog) {
    catalog = import(`../shared/i18n/${locale}/common.ts`).then((module) => module.default);
    commonCatalogs.set(locale, catalog);
  }
  return catalog;
}

export async function commonText(locale: Locale, key: keyof typeof enCommon): Promise<string> {
  const catalog = await commonCatalog(locale);
  return format(locale, catalog[key] ?? enCommon[key]);
}

export function tr(locale: Locale, key: ServerKey, params?: Params): string {
  const factor = key.slice(7);
  if (["invalidTwoFactorCode", "twoFactorExpired", "twoFactorAlreadyEnabled"].includes(factor)) {
    return format(locale, featureCatalog(locale)[factor as FactorError], params);
  }
  return format(locale, lookup(CATALOGS[locale], key) ?? lookup(en, key) ?? key, params);
}

/** The client names its language on every request; anything else falls back to the browser's. */
export function requestLocale(req: Request): Locale {
  const sent = req.headers.get("x-locale");
  return isLocale(sent) ? sent : acceptLanguage(req.headers.get("accept-language"));
}

export const userLocale = (u: { locale: string }): Locale => (isLocale(u.locale) ? u.locale : "en");
