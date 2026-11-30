import { beforeEach, expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { ColorPicker } from "./colorpicker";
import { t } from "./i18n";

beforeEach(() => {
  Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { body: {} } });
});

function render(value: string, label = "Accent colour") {
  return load(renderToStaticMarkup(<ColorPicker value={value} onChange={() => {}} label={label} />));
}

test("shows the selected colour on a closed, accessible trigger", () => {
  const $ = render("#2438d6");
  const trigger = $("button.dp-trigger");
  expect(trigger.attr("aria-haspopup")).toBe("dialog");
  expect(trigger.attr("aria-expanded")).toBe("false");
  expect(trigger.attr("aria-label")).toBe(t("common.fieldValue", { label: "Accent colour", value: "#2438d6" }));
  expect(trigger.text()).toBe("#2438d6");
  expect(trigger.find(".cp-chip").attr("style")).toContain("background:#2438d6");
  expect($(".cp-pop").length).toBe(0);
});

test("keeps the supplied value untouched in the trigger", () => {
  const $ = render("#ABCDEF", "Colour");
  expect($("button.dp-trigger").text()).toBe("#ABCDEF");
  expect($("button.dp-trigger").find(".cp-chip").attr("style")).toContain("#ABCDEF");
});

test("an invalid colour does not break the closed picker", () => {
  const $ = render("not-a-colour", "Colour");
  expect($("button.dp-trigger").text()).toBe("not-a-colour");
  expect($("button.dp-trigger").attr("aria-expanded")).toBe("false");
});
