import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";

mock.module("./shell", () => ({
  AdminPage: () => <div data-admin-page="stub" />,
}));

const { default: Admin, STAFF_BUNDLE_MARK, ready } = await import("./index");

test("wraps the admin page in the staff-only bundle marker", () => {
  const $ = load(renderToStaticMarkup(<Admin />));
  expect(STAFF_BUNDLE_MARK).toBe("spin:staff-only-bundle");
  expect($("[data-bundle]").attr("data-bundle")).toBe(STAFF_BUNDLE_MARK);
  expect($("[data-bundle]").attr("style")).toContain("display:contents");
  expect($("[data-admin-page=stub]").length).toBe(1);
});

test("the bundle exposes the admin locale readiness promise", async () => {
  await expect(ready).resolves.toBeUndefined();
});
