import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import * as real from "../lib";

const titles: (string | null | undefined)[] = [];

mock.module("../lib", () => ({
  ...real,
  useTitle: (title: string | null | undefined) => {
    titles.push(title);
  },
}));

const { Catalogue } = await import("./catalogue");

function render(path: string) {
  titles.length = 0;
  return load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={[path]}>
        <Catalogue />
      </MemoryRouter>
    )
  );
}

const tabs = ($: ReturnType<typeof load>) => $(".tabs button");

test("defaults to duplicate artists and marks that tab active", () => {
  const $ = render("/admin/catalogue");
  expect(titles).toEqual(["Catalogue"]);
  expect(
    tabs($)
      .map((_, tab) => $(tab).text())
      .get()
  ).toEqual(["Duplicate artists", "Edit and merge", "Orphans", "Tags"]);
  expect(
    tabs($)
      .map((_, tab) => $(tab).hasClass("active"))
      .get()
  ).toEqual([true, false, false, false]);
  expect($(".muted.small").text()).toContain("Loading");
});

test("honours the tab query parameter", () => {
  const $ = render("/admin/catalogue?tab=browse");
  expect(
    $(".tabs button")
      .map((_, tab) => $(tab).hasClass("active"))
      .get()
  ).toEqual([false, true, false, false]);
  expect($(".muted.small").text()).toContain("Loading");
});

test("an unknown tab falls back to tags without marking a tab active", () => {
  const $ = render("/admin/catalogue?tab=unexpected");
  expect(
    tabs($)
      .map((_, tab) => $(tab).hasClass("active"))
      .get()
  ).toEqual([false, false, false, false]);
  expect($(".muted.small").text()).toContain("Loading");
});
