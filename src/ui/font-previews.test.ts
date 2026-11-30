import { expect, test } from "bun:test";
import { FONT_PREVIEW_HEIGHT, FONT_PREVIEW_TOP, FONT_PREVIEWS } from "./font-previews";

test("every font preview carries drawable outline data", () => {
  const previews = Object.entries(FONT_PREVIEWS);
  expect(previews.length).toBeGreaterThan(0);
  for (const [id, preview] of previews) {
    expect(id.length).toBeGreaterThan(0);
    expect(preview.width).toBeGreaterThan(0);
    expect(preview.d.startsWith("M")).toBe(true);
    expect(preview.d.trimEnd().endsWith("Z")).toBe(true);
  }
});

test("preview metrics leave room for the glyphs above the baseline", () => {
  expect(FONT_PREVIEW_TOP).toBeGreaterThanOrEqual(0);
  expect(FONT_PREVIEW_HEIGHT).toBeGreaterThan(FONT_PREVIEW_TOP);
});

test("the default display font is available", () => {
  expect(FONT_PREVIEWS["dm-sans"]?.d.length).toBeGreaterThan(100);
  expect(FONT_PREVIEWS["dm-sans"]?.width).toBeGreaterThan(0);
});
