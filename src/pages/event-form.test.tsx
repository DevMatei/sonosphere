import { expect, mock, test } from "bun:test";
import * as React from "react";
import type { EventPage } from "../../shared/events";
import { installBrowserStubs, renderPage, resetTitles, titles } from "./test-utils";

mock.module("react", () => ({ ...React, lazy: () => () => null }));
installBrowserStubs();
const { EventForm } = await import("./event-form");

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
  artists: [
    { name: "Cocteau Twins", image: null },
    { name: "Slowdive", image: null },
  ],
  attendees: { going: [], interested: [] },
  mine: true,
  shoutCount: 0,
};

test("renders the add-event form with empty fields and the submit action", () => {
  resetTitles();
  const $ = renderPage(<EventForm />);
  expect(titles).toEqual(["common.titleAddEvent"]);
  expect($("h1.page-title").text()).toBe("events.addAnEvent");
  expect($("form.form.card").length).toBe(1);
  expect($("label").text()).toContain("events.lineupLabel");
  expect($("input[required]").length).toBe(1);
  expect($("input[type=url]").attr("placeholder")).toBe("https://");
  expect($("textarea").attr("rows")).toBe("4");
  expect($("[role=combobox]").length).toBe(1);
  expect($("[role=combobox]").text()).not.toBe("");
  expect($("button[type=submit]").text()).toBe("events.addEvent");
  expect($("input[type=url]").val()).toBe("");
  expect($("textarea").val()).toBe("");
});

test("prefills the edit form from the event", () => {
  resetTitles();
  const $ = renderPage(<EventForm event={event} />);
  expect(titles).toEqual(["common.titleEditEvent"]);
  expect($("h1.page-title").text()).toBe("events.editAnEvent");
  expect($("input").first().val()).toBe("Cocteau Twins, Slowdive");
  expect($("input").eq(1).val()).toBe("Treasure tour");
  expect($("input[type=url]").val()).toBe("https://example.com/event");
  expect($("textarea").val()).toBe("A night of dream pop");
  expect($("[role=combobox]").text()).toBe("Europe/London");
  expect($("button[type=submit]").text()).toBe("events.saveChanges");
});
