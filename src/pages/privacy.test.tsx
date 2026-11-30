import { expect, test } from "bun:test";
import { installBrowserStubs, renderPage, resetTitles, titles } from "./test-utils";

installBrowserStubs();
const { default: Privacy } = await import("./privacy");

test("renders every privacy policy section and its internal links", () => {
  resetTitles();
  const $ = renderPage(<Privacy />);
  expect(titles).toEqual(["common.titlePrivacy"]);
  expect($("h1.page-title").text()).toBe("common.titlePrivacy");
  expect($("h2").length).toBe(17);

  const links = $("a")
    .map((_, a) => $(a).attr("href"))
    .get();
  expect(links.filter((href) => href === "/terms")).toHaveLength(1);
  expect(links.filter((href) => href === "/settings/privacy")).toHaveLength(2);
  expect(links.filter((href) => href === "/settings/data")).toHaveLength(1);
  expect(links.filter((href) => href === "mailto:legal@sonosphere.fm")).toHaveLength(5);
});

test("covers the privacy rights, retention and California sections", () => {
  const text = renderPage(<Privacy />).text();
  for (const heading of [
    "8. Retention",
    "9. Your Choices",
    "10. Privacy Rights",
    "11. Notice to California Residents",
    "17. Contact",
  ])
    expect(text).toContain(heading);
  expect(text).toContain("You may restrict the visibility of your recent and historical listening activity");
});
