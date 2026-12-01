import "../test-i18n";
import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { ProfileLinksEditor } from "./profile-links-editor";
import type { ProfileLink } from "../../shared/profile-links";

const links: ProfileLink[] = [
  { label: "Bandcamp", url: "https://artist.bandcamp.com" },
  { label: "GitHub", url: "https://github.com/artist" },
];

function render(items: ProfileLink[]) {
  return load(renderToStaticMarkup(<ProfileLinksEditor links={items} onChange={() => {}} />));
}

test("renders editable rows with reorder grips and remove controls", () => {
  const $ = render(links);
  expect($("fieldset legend").text()).toBe("Profile links");
  expect($("ol > li").length).toBe(2);

  const first = $("ol > li").eq(0);
  expect(first.find("button.profile-link-grip").attr("id")).toBe("profile-link-grip-0");
  expect(first.find("button.profile-link-grip").attr("aria-label")).toContain("Reorder link 1");
  expect(first.find("input").eq(0).attr("aria-label")).toBe("Link 1 label");
  expect(first.find("input").eq(0).val()).toBe("Bandcamp");
  expect(first.find("input").eq(1).attr("aria-label")).toBe("Link 1 URL");
  expect(first.find("input").eq(1).attr("type")).toBe("url");
  expect(first.find("input").eq(1).attr("required")).toBeDefined();
  expect(first.find("input").eq(1).val()).toBe("https://artist.bandcamp.com");
  expect(first.find("button").last().attr("aria-label")).toBe("Remove link 1");

  expect(
    $("button")
      .filter((_, button) => $(button).text().includes("Add link"))
      .attr("disabled")
  ).toBeUndefined();
});

test("an empty editor has no rows but can add the first link", () => {
  const $ = render([]);
  expect($("ol").length).toBe(0);
  const add = $("button").filter((_, button) => $(button).text().includes("Add link"));
  expect(add.length).toBe(1);
  expect(add.attr("disabled")).toBeUndefined();
});

test("stops adding links at the maximum", () => {
  const $ = render(Array.from({ length: 8 }, (_, i) => ({ label: `Link ${i + 1}`, url: `https://example.com/${i}` })));
  expect($("ol > li").length).toBe(8);
  expect(
    $("button")
      .filter((_, button) => $(button).text().includes("Add link"))
      .attr("aria-disabled")
  ).toBe("true");
});
