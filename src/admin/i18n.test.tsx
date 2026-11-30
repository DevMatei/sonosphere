import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { t, tx } from "./i18n";

test("translates admin keys from the English catalogue", () => {
  expect(t("admin.navAudit")).toBe("Audit log");
  expect(t("admin.typeToConfirm", { text: "alice" })).toBe("Type alice to confirm");
});

test("counts use the singular or plural form", () => {
  expect(t("admin.entries", { count: 1 })).toBe("1 entry");
  expect(t("admin.entries", { count: 2 })).toBe("2 entries");
});

test("tx keeps inline elements and text parameters", () => {
  const html = renderToStaticMarkup(<>{tx("admin.typeToConfirm", { text: <code>alice</code> })}</>);
  expect(html).toBe("Type <code>alice</code> to confirm");
});

test("tx leaves unknown placeholders untouched", () => {
  expect(renderToStaticMarkup(<>{tx("admin.entries", { count: 2 })}</>)).toBe("2 entries");
  expect(renderToStaticMarkup(<>{tx("admin.auditBackToVersion", {})}</>)).toBe("back to version {version}");
});

test("an unknown key falls back to the key itself", () => {
  const missing = t as unknown as (key: string) => string;
  expect(missing("admin.noSuchKey")).toBe("admin.noSuchKey");
});

test("the locale load promise settles for English", async () => {
  const admin = await import("./i18n");
  await expect(admin.ready).resolves.toBeUndefined();
});
