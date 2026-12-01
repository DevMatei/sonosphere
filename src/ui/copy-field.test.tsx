import "../test-i18n";
import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { CopyField, selectContents } from "./copy-field";

test("shows the labelled value and a copy control", () => {
  const $ = load(renderToStaticMarkup(<CopyField label="Recovery key" value="ABC-123" />));
  expect($(".copy-field").length).toBe(1);
  expect($(".copy-label").text()).toBe("Recovery key");
  expect($(".copy-value > span").text()).toBe("ABC-123");
  const button = $("button");
  expect(button.length).toBe(1);
  expect(button.text()).toBe("Copy");
  expect(button.attr("type")).toBe("button");
});

test("selectContents selects only the clicked value", () => {
  const range = { selectNodeContents: mock() };
  const selection = { removeAllRanges: mock(), addRange: mock() };
  const target = { nodeName: "SPAN" };
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { createRange: () => range },
  });
  Object.defineProperty(globalThis, "getSelection", {
    configurable: true,
    value: () => selection,
  });
  try {
    selectContents({ currentTarget: target } as unknown as Parameters<typeof selectContents>[0]);
    expect(range.selectNodeContents).toHaveBeenCalledTimes(1);
    expect(range.selectNodeContents).toHaveBeenCalledWith(target);
    expect(selection.removeAllRanges).toHaveBeenCalledTimes(1);
    expect(selection.addRange).toHaveBeenCalledWith(range);
  } finally {
    Reflect.deleteProperty(globalThis, "document");
    Reflect.deleteProperty(globalThis, "getSelection");
  }
});

test("survives browsers without a selection api", () => {
  const range = { selectNodeContents: mock() };
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { createRange: () => range },
  });
  Object.defineProperty(globalThis, "getSelection", { configurable: true, value: () => undefined });
  try {
    expect(() =>
      selectContents({ currentTarget: {} } as unknown as Parameters<typeof selectContents>[0])
    ).not.toThrow();
    expect(range.selectNodeContents).toHaveBeenCalledTimes(1);
  } finally {
    Reflect.deleteProperty(globalThis, "document");
    Reflect.deleteProperty(globalThis, "getSelection");
  }
});
