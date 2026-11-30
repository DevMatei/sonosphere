import { expect, test } from "bun:test";
import { installBrowserStubs, renderPage, resetTitles, titles } from "./test-utils";

installBrowserStubs();
const { NotFound } = await import("./notfound");

test("renders the 404 page with search and navigation links", () => {
  resetTitles();
  const $ = renderPage(<NotFound />);
  expect(titles).toEqual(["common.titleNotFound"]);
  expect($(".not-found-code").text()).toBe("404");
  expect($("h1").text()).toBe("common.pageNotFound");
  expect($("form[role=search]").length).toBe(1);
  expect($("input[aria-label='common.searchMusic']").length).toBe(1);
  expect(
    $(".not-found-links a")
      .map((_, a) => $(a).attr("href"))
      .get()
  ).toEqual(["/", "/charts"]);
});

test("starts with an empty search that submits through the page form", () => {
  const $ = renderPage(<NotFound />);
  expect($("form[role=search]").attr("action")).toBeUndefined();
  expect($("form[role=search] input").val()).toBe("");
  expect($("form[role=search] button[type=submit]").length).toBe(1);
});
