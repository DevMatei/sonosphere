import { expect, test } from "bun:test";
import { load } from "cheerio";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import MdEditor from "./md-editor";
import { t } from "./i18n";

const noop = () => {};

function render(element: ReactElement) {
  return load(renderToStaticMarkup(element));
}

test("renders the formatting toolbar and an accessible multiline textbox", () => {
  const $ = render(<MdEditor value="Hello" onChange={noop} label="Body" placeholder="Write something" rows={4} />);
  const toolbar = $("[role=toolbar]");
  expect(toolbar.attr("aria-label")).toBe(t("common.mdFormatting"));
  expect(toolbar.find("button").length).toBe(9);
  expect(
    toolbar
      .find("button")
      .map((_, b) => $(b).attr("aria-label"))
      .get()
  ).toEqual([
    t("common.mdBold"),
    t("common.mdItalic"),
    t("common.mdStrikethrough"),
    t("common.mdCode"),
    t("common.mdLink"),
    t("common.mdHeading"),
    t("common.mdQuote"),
    t("common.mdBulletedList"),
    t("common.mdNumberedList"),
  ]);
  expect(toolbar.find("button").first().attr("type")).toBe("button");
  expect(toolbar.find("button").first().attr("title")).toContain("B");
  expect(toolbar.find("button").first().attr("aria-pressed")).toBe("false");

  const box = $("[role=textbox]");
  expect(box.attr("aria-label")).toBe("Body");
  expect(box.attr("aria-multiline")).toBe("true");
  expect(box.attr("data-placeholder")).toBe("Write something");
  expect(box.attr("class")).toBe("md-input md");
  expect(box.attr("style")).toContain("4 * 1.6em + 22px");
});

test("shows the character count only near the limit", () => {
  expect(
    render(<MdEditor value={"x".repeat(50)} onChange={noop} label="Body" maxLength={100} />)(".md-count").length
  ).toBe(0);
  const $ = render(<MdEditor value={"x".repeat(95)} onChange={noop} label="Body" maxLength={100} />);
  expect($(".md-count").text()).toBe("95 / 100");
});

test("adds a plain image tool when images are allowed without uploads", () => {
  const $ = render(<MdEditor value="" onChange={noop} label="Body" images />);
  const buttons = $("[role=toolbar] button");
  expect(buttons.length).toBe(10);
  expect(buttons.last().attr("aria-label")).toBe(t("common.mdImage"));
  expect($("input[type=file]").length).toBe(0);
});

test("adds a hidden upload input and button for an image upload target", () => {
  const $ = render(<MdEditor value="" onChange={noop} label="Body" imageUpload="about" />);
  expect($("[role=toolbar] button").length).toBe(10);
  expect($("[role=toolbar]").text()).not.toContain(t("common.mdImage"));
  expect($("button[aria-label='" + t("common.mdUploadImage") + "']").length).toBe(1);
  const input = $("input[type=file]");
  expect(input.length).toBe(1);
  expect(input.attr("accept")).toBe("image/png,image/jpeg,image/webp,image/gif");
  expect(input.attr("hidden")).toBe("hidden");
});
