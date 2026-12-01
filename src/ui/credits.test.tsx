import "../test-i18n";
import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { GuestCredits } from "./credits";

function render(guests?: string[]) {
  return load(
    renderToStaticMarkup(
      <MemoryRouter>
        <GuestCredits guests={guests} />
      </MemoryRouter>
    )
  );
}

test("missing guest credits render no featuring line", () => {
  expect(render().text()).toBe("");
  expect(render([]).text()).toBe("");
});

test("guest credits render linked names with separators", () => {
  const $ = render(["First Guest", "Second Guest"]);
  expect($.text()).toContain("feat.");
  expect(
    $("a")
      .map((_, link) => $(link).text())
      .get()
  ).toEqual(["First Guest", "Second Guest"]);
  expect($("a").first().attr("href")).toBe("/music/First+Guest");
});
