import "../test-i18n";
import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { UsernameFontPicker } from "./username-font-picker";
import type { UsernameFont } from "../../shared/username-fonts";

function render(value: UsernameFont, disabled = false) {
  return load(renderToStaticMarkup(<UsernameFontPicker value={value} onChange={() => {}} disabled={disabled} />));
}

test("shows the selected font in a collapsed trigger", () => {
  const $ = render("inter");
  const trigger = $("button.username-font-trigger");
  expect(trigger.length).toBe(1);
  expect(trigger.attr("aria-label")).toBe("Username font: Inter");
  expect(trigger.attr("aria-haspopup")).toBe("dialog");
  expect(trigger.attr("aria-expanded")).toBe("false");
  expect(trigger.text()).toContain("Inter");
  expect($("[role=dialog]").length).toBe(0);
});

test("labels the default option through the site copy", () => {
  const $ = render("default");
  expect($("button.username-font-trigger").attr("aria-label")).toBe("Username font: Site default");
  expect($("button.username-font-trigger").text()).toContain("Site default");
});

test("a disabled picker cannot be expanded", () => {
  const $ = render("inter", true);
  const trigger = $("button.username-font-trigger");
  expect(trigger.attr("disabled")).toBeDefined();
  expect(trigger.attr("aria-expanded")).toBe("false");
  expect($("[role=dialog]").length).toBe(0);
});

test("an unknown stored font falls back to the site default label", () => {
  const $ = render("not-a-font" as UsernameFont);
  expect($("button.username-font-trigger").attr("aria-label")).toBe("Username font: Site default");
});
