import { expect, mock, test } from "bun:test";
import * as React from "react";
import type { EventPage } from "../../shared/events";
import { installBrowserStubs, renderPage, setApi, setApiError } from "./test-utils";

mock.module("react", () => ({ ...React, lazy: () => () => null }));
installBrowserStubs();
const { EventEdit } = await import("./event-edit");

const event: EventPage = {
  id: 11,
  title: "Treasure tour",
  venue: "The Venue",
  city: "London",
  country: "GB",
  startsAt: 1_700_000_000,
  timezone: "Europe/London",
  timeKnown: true,
  description: "A night of dream pop",
  url: "https://example.com/event",
  creator: "alice",
  source: "manual",
  going: 1,
  interested: 2,
  status: null,
  artists: [{ name: "Cocteau Twins", image: null }],
  attendees: { going: [], interested: [] },
  mine: true,
  shoutCount: 0,
};

const route = { route: "/event/11/edit", path: "/event/:id/edit" };

test("loads the event and opens the edit form for its creator", () => {
  setApi((path) => (path.startsWith("/event/11") ? event : null));
  const $ = renderPage(<EventEdit />, route);
  expect($("h1.page-title").text()).toBe("events.editAnEvent");
  expect($("input").first().val()).toBe("Cocteau Twins");
  expect($("input").eq(1).val()).toBe("Treasure tour");
});

test("refuses the edit form to everyone else", () => {
  setApi((path) => (path.startsWith("/event/11") ? { ...event, mine: false } : null));
  const $ = renderPage(<EventEdit />, route);
  expect($("h1.page-title").length).toBe(0);
  expect($("p.muted").text()).toBe("events.onlyCreatorEdit");
});

test("shows the API error for a missing event", () => {
  setApiError({ status: 404, message: "not found" });
  const $ = renderPage(<EventEdit />, route);
  expect($(".state.error").text()).toContain("common.nothingHere");
  expect($("form").length).toBe(0);
});
