import { expect, test } from "bun:test";
import en from "../shared/i18n/en/server";
import enCommon from "../shared/i18n/en/common";
import es from "../shared/i18n/es/server";
import esCommon from "../shared/i18n/es/common";
import { featureCatalog } from "../shared/i18n/features";
import { commonText, requestLocale, tr, userLocale, type ServerKey } from "./i18n";

const request = (headers: Record<string, string> = {}) =>
  new Request("https://sonosphere.test/api/charts", { headers });

test("tr returns the requested locale's translation", () => {
  expect(tr("en", "errors.notFound")).toBe(en.errors.notFound);
  expect(tr("es", "errors.notFound")).toBe(es.errors.notFound);
  expect(tr("es", "errors.notFound")).not.toBe(en.errors.notFound);
});

test("tr interpolates parameters and leaves missing ones intact", () => {
  expect(tr("en", "errors.invalidUsername", { min: 3 })).toContain("3");
  expect(tr("en", "errors.invalidUsername", { min: 3 })).not.toContain("{min}");
  expect(tr("en", "errors.invalidUsername")).toContain("{min}");
});

test("tr picks plural forms and localizes counts", () => {
  const one = tr("en", "mail.purgeSubject", { count: 1 });
  const many = tr("en", "mail.purgeSubject", { count: 2 });
  expect(one).toBe(en.mail.purgeSubject.one!.replace("{count}", "1"));
  expect(many).toBe(en.mail.purgeSubject.other.replace("{count}", "2"));

  const large = tr("en", "mail.purgeSubject", { count: 1000 });
  expect(large).toContain("1,000");
});

test("tr uses the feature catalog for two-factor error keys", () => {
  for (const key of ["invalidTwoFactorCode", "twoFactorExpired", "twoFactorAlreadyEnabled"] as const) {
    expect(tr("en", `errors.${key}`)).toBe(featureCatalog("en")[key]);
    expect(tr("es", `errors.${key}`)).toBe(featureCatalog("es")[key]);
  }
});

test("tr falls back to the key itself when no translation exists", () => {
  expect(tr("en", "unknown.key" as ServerKey)).toBe("unknown.key");
  expect(tr("es", "unknown.key" as ServerKey)).toBe("unknown.key");
});

test("requestLocale prefers a valid x-locale header", () => {
  expect(requestLocale(request({ "x-locale": "fr", "accept-language": "de-DE" }))).toBe("fr");
  expect(requestLocale(request({ "x-locale": "zh-Hans", "accept-language": "en" }))).toBe("zh-Hans");
});

test("requestLocale falls back to the browser's language list", () => {
  expect(requestLocale(request({ "accept-language": "de-DE,de;q=0.9,en;q=0.8" }))).toBe("de");
  expect(requestLocale(request({ "accept-language": "en;q=0.5, ja;q=0.9" }))).toBe("ja");
  expect(requestLocale(request({ "accept-language": "en;q=0, fr;q=0.8" }))).toBe("fr");
  expect(requestLocale(request({ "accept-language": "zh-TW,zh;q=0.9" }))).toBe("zh-Hans");
  expect(requestLocale(request({ "accept-language": "xx-YY" }))).toBe("en");
  expect(requestLocale(request())).toBe("en");
});

test("requestLocale ignores an invalid x-locale", () => {
  expect(requestLocale(request({ "x-locale": "xx", "accept-language": "ja" }))).toBe("ja");
  expect(requestLocale(request({ "x-locale": "" }))).toBe("en");
});

test("userLocale validates the stored account locale", () => {
  expect(userLocale({ locale: "pt" })).toBe("pt");
  expect(userLocale({ locale: "zh-Hans" })).toBe("zh-Hans");
  expect(userLocale({ locale: "not-a-locale" })).toBe("en");
  expect(userLocale({ locale: "" })).toBe("en");
});

test("commonText loads English synchronously and other locales on demand", async () => {
  expect(await commonText("en", "tryAgain")).toBe(enCommon.tryAgain);
  expect(await commonText("es", "tryAgain")).toBe(esCommon.tryAgain);
  expect(await commonText("es", "tryAgain")).not.toBe(enCommon.tryAgain);
  expect(await commonText("ar", "tryAgain")).toBe("حاول مجددًا");
});

test("commonText reuses each locale's catalog", async () => {
  const [first, second] = await Promise.all([commonText("de", "language"), commonText("de", "language")]);
  expect(first).toBe(second);
  expect(first).not.toBe(enCommon.language);
});
