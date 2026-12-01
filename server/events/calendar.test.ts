import { expect, test } from "bun:test";
import { calendar } from "./calendar";

const site = new URL("https://sonosphere.test");
const event = {
  id: 42,
  title: "Fest, Night; Two\\Encore\r\nATTENDEE:injected",
  venue: "The Hall",
  city: "Auckland",
  country: "New Zealand",
  startsAt: Date.parse("2026-12-01T11:30:00Z") / 1000,
  timezone: "Pacific/Auckland",
  timeKnown: true,
  createdAt: Date.parse("2026-11-01T00:00:00Z") / 1000,
  description: "🎵".repeat(40),
};

test("escapes event text and folds at UTF-8 character boundaries", () => {
  const ics = calendar([event], site);
  const unfolded = ics.replaceAll("\r\n ", "");
  expect(unfolded).toContain("SUMMARY:Fest\\, Night\\; Two\\\\Encore\\nATTENDEE:injected\r\n");
  expect(unfolded).toContain("LOCATION:The Hall\\, Auckland\\, New Zealand\r\n");
  expect(unfolded).toContain(`DESCRIPTION:${event.description}\r\n`);
  expect(unfolded).toContain("UID:event-42@sonosphere.test\r\n");
  expect(unfolded).toContain("URL:https://sonosphere.test/event/42\r\n");
  expect(unfolded).toContain("DTSTART:20261201T113000Z\r\n");
  expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  for (const line of ics.split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
});

test("uses the venue's date for an all-day event", () => {
  expect(calendar([{ ...event, timeKnown: false }], site)).toContain("DTSTART;VALUE=DATE:20261202\r\n");
});
