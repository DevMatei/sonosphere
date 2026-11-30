import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { FeedLinks } from "./feed-links";

const render = (name: string, hidden: boolean, locked: boolean) =>
  load(renderToStaticMarkup(<FeedLinks name={name} hidden={hidden} locked={locked} />));

test("lists every feed with an encoded owner path", () => {
  const $ = render("Some Artist", false, false);
  expect($("nav").attr("aria-label")).toBe("RSS feeds");
  const links = $("a");
  expect(links.length).toBe(5);
  expect(links.map((_, link) => $(link).text()).get()).toEqual([
    "Journal",
    "Recent tracks",
    "Top artists",
    "Top albums",
    "Top tracks",
  ]);
  expect(links.first().attr("href")).toBe("/api/feeds/Some%20Artist/journal");
  expect(links.first().attr("type")).toBe("application/rss+xml");
  expect(links.map((_, link) => $(link).attr("href")).get()).toEqual([
    "/api/feeds/Some%20Artist/journal",
    "/api/feeds/Some%20Artist/recent",
    "/api/feeds/Some%20Artist/artists",
    "/api/feeds/Some%20Artist/albums",
    "/api/feeds/Some%20Artist/tracks",
  ]);
});

test("hidden listening omits recent tracks", () => {
  const $ = render("owner", true, false);
  expect(
    $("a")
      .map((_, link) => $(link).text())
      .get()
  ).toEqual(["Journal", "Top artists", "Top albums", "Top tracks"]);
});

test("a locked profile only exposes the journal feed", () => {
  const $ = render("owner", true, true);
  expect($("a").length).toBe(1);
  expect($("a").text()).toBe("Journal");
  expect($("a").attr("href")).toBe("/api/feeds/owner/journal");
});
