import "../test-i18n";
import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { EventList } from "./events";
import type { EventSummary } from "../../shared/events";

const event = (overrides: Partial<EventSummary> = {}): EventSummary => ({
  id: 7,
  title: "Night Shift",
  venue: "The Hall",
  city: "Lisbon",
  country: "PT",
  startsAt: 1700000000,
  timezone: "UTC",
  timeKnown: true,
  description: "",
  url: "",
  creator: null,
  source: "manual",
  going: 12,
  interested: 3,
  status: "going",
  artists: [
    { name: "First Act", image: null },
    { name: "Second Act", image: null },
  ],
  ...overrides,
});

function render(items: EventSummary[]) {
  return load(
    renderToStaticMarkup(
      <MemoryRouter>
        <EventList items={items} />
      </MemoryRouter>
    )
  );
}

test("renders a calendar entry, lineup, location and attendance", () => {
  const $ = render([event()]);
  const item = $(".events li");
  expect(item.length).toBe(1);
  expect(item.find("a.strong").attr("href")).toBe("/event/7");
  expect(item.find("a.strong").text()).toBe("Night Shift");
  expect(item.text()).toContain("First Act, Second Act");
  expect(item.text()).toContain("The Hall · Lisbon, PT");
  expect(item.find(".badge").text()).toBe("Going");
  expect(item.text()).toContain("12 going");
  expect(item.find("span").first().text()).toBe("Nov");
  expect(item.find("b").text()).toBe("14");
  expect(item.text()).toContain("2023");
});

test("omits the year for an event in the current year and the country when unknown", () => {
  const $ = render([event({ country: "", startsAt: Math.floor(Date.now() / 1000) })]);
  const item = $(".events li");
  expect(item.text()).not.toContain(String(new Date().getFullYear()));
  expect(item.text()).toContain("The Hall · Lisbon");
  expect(item.text()).not.toContain("Lisbon,");
});

test("uses the interested label and leaves out a missing status badge", () => {
  const interested = render([event({ status: "interested" })]);
  expect(interested(".badge").text()).toBe("Interested");

  const anonymous = render([event({ status: null })]);
  expect(anonymous(".badge").length).toBe(0);
});

test("an empty list explains that there are no events", () => {
  const $ = render([]);
  expect($(".events").length).toBe(0);
  expect($(".state.empty").text()).toBe("No events found.");
});
