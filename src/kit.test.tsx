import { expect, test } from "bun:test";
import { load } from "cheerio";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { Button, Input, RouteLink, SearchField, isServerLink } from "./kit";
import { t } from "./i18n";

function render(element: ReactElement) {
  return load(renderToStaticMarkup(<MemoryRouter>{element}</MemoryRouter>));
}

test("recognizes server and API links", () => {
  expect(isServerLink("https://example.com")).toBe(true);
  expect(isServerLink("http://example.com")).toBe(true);
  expect(isServerLink("/api/image/abc")).toBe(true);
  expect(isServerLink("/discord")).toBe(true);
  expect(isServerLink("/help")).toBe(false);
  expect(isServerLink("/help/faq")).toBe(false);
  expect(isServerLink("/developers?tab=api")).toBe(false);
  expect(isServerLink("/developers#keys")).toBe(false);

  expect(isServerLink("/music/Artist")).toBe(false);
  expect(isServerLink("/helpful")).toBe(false);
  expect(isServerLink("/discordian")).toBe(false);
  expect(isServerLink("mailto:support@sonosphere.fm")).toBe(false);
  expect(isServerLink("")).toBe(false);
});

test("RouteLink keeps server links as plain anchors and routes internal ones", () => {
  const external = render(<RouteLink href="https://example.com/docs">Docs</RouteLink>);
  expect(external("a").attr("href")).toBe("https://example.com/docs");

  const internal = render(<RouteLink href="/music/Artist">Artist</RouteLink>);
  expect(internal("a").attr("href")).toBe("/music/Artist");
  expect(internal("a").text()).toBe("Artist");

  const empty = render(<RouteLink>No href</RouteLink>);
  expect(empty("a").attr("href")).toBe("/");
});

test("Button labels icon-only controls and keeps native types", () => {
  const $ = render(
    <Button kind="btn" aria-label="Close" type="button">
      <span aria-hidden>X</span>
    </Button>
  );
  const button = $("button");
  expect(button.attr("aria-label")).toBe("Close");
  expect(button.attr("type")).toBe("button");

  const submit = render(<Button kind="btn">Save</Button>);
  expect(submit("button").attr("aria-label")).toBeUndefined();
  expect(submit("button").attr("type")).toBe("submit");
  expect(submit("button").text()).toContain("Save");
});

test("Button renders a link when given an href and can download", () => {
  const $ = render(
    <Button kind="btn ghost" href="/export" download>
      Export
    </Button>
  );
  const link = $("a");
  expect(link.attr("href")).toBe("/export");
  expect(link.attr("download")).toBe("");
  expect($("button").length).toBe(0);
});

test("SearchField clears only when there is a value and always offers submit", () => {
  const empty = render(<SearchField value="" onChange={() => {}} />);
  expect(empty(".search-field input").attr("aria-label")).toBe(t("common.search"));
  expect(empty("button").length).toBe(1);
  expect(empty("button").attr("aria-label")).toBe(t("common.search"));

  const filled = render(<SearchField value="artist" onChange={() => {}} clearable />);
  expect(filled("button").length).toBe(2);
  expect(filled("button").first().attr("aria-label")).toBe(t("common.clearSearch"));
  expect(filled("button").last().attr("aria-label")).toBe(t("common.search"));
  expect(filled("input").attr("value")).toBe("artist");
});

test("native input types keep the browser control", () => {
  const $ = render(<Input type="date" value="2024-01-02" onChange={() => {}} aria-label="Date" />);
  const input = $("input");
  expect(input.attr("type")).toBe("date");
  expect(input.attr("value")).toBe("2024-01-02");
  expect(input.attr("class")).toContain("native-input");
});
