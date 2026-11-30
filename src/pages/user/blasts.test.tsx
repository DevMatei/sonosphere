import { expect, test } from "bun:test";
import type { Blasts, Throwback, TopArtist, TopTrack } from "../../../shared/listening";
import { installBrowserStubs, renderPage } from "../test-utils";

installBrowserStubs();
const { BlastsBody } = await import("./blasts");

const artist: TopArtist = { id: 1, name: "Cocteau Twins", image: "ct.jpg", playcount: 12, listeners: 9 };
const track: TopTrack = {
  id: 2,
  title: "Lorelei",
  duration: 220,
  artist: "Cocteau Twins",
  album: "Treasure",
  image: "tr.jpg",
  playcount: 7,
  listeners: 5,
  loved: 0,
};
const throwback: Throwback = {
  year: 2020,
  from: "2020-03-01",
  to: "2020-03-31",
  playcount: 19,
  topArtists: [artist],
  topTracks: [track],
};

const blasts = (years: Throwback[]): Blasts => ({ date: "2024-03-15", years });

test("renders a throwback year with its top artists, tracks and library link", () => {
  const $ = renderPage(<BlastsBody b={blasts([throwback])} name="alice" />);
  expect($("h2.report-title").text()).toContain("user.blastsTitle");
  expect($("h2.report-title").text()).toContain("alice");
  expect($("section.section").length).toBe(1);
  expect($("section.section .more").attr("href")).toBe("/user/alice/library?from=2020-03-01&to=2020-03-31");
  expect($("section.section .more").text()).toContain("user.scrobbleCount");
  expect($("a[href='/music/Cocteau+Twins']").length).toBeGreaterThan(0);
  expect($("a[href='/music/Cocteau+Twins/_/Lorelei']").text()).toBe("Lorelei");
});

test("renders one section per throwback year", () => {
  const $ = renderPage(
    <BlastsBody
      b={blasts([throwback, { ...throwback, year: 2016, from: "2016-03-01", to: "2016-03-31", playcount: 4 }])}
      name="alice"
    />
  );
  expect($("section.section").length).toBe(2);
  expect($("section.section .more").last().attr("href")).toBe("/user/alice/library?from=2016-03-01&to=2016-03-31");
});

test("shows an empty state for a date with no listening history", () => {
  const $ = renderPage(<BlastsBody b={blasts([])} name="alice" />);
  expect($(".state.empty").text()).toBe("user.blastsEmpty");
  expect($("section.section").length).toBe(0);
});
