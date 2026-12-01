import { bad, missing, type Body, type Viewer } from "../http";
import { shoutCount } from "../shouts/repo";
import { clean } from "../util";
import * as repo from "./repo";
import { validZone, wallTime } from "../time";
import type { EventPage } from "../../shared/events";
import { countryName } from "../../shared/countries";

/** Adds the event with `creator` marked as going. Returns its id. */
export async function addEvent(b: Body, creator: Viewer): Promise<number> {
  const { event, artists } = parseEvent(b);
  return repo.createEvent(event, artists, creator.id);
}

/** Applies the submitted fields to an event the editor created. Returns false when they didn't. */
export async function editEvent(id: number, b: Body, editor: Viewer): Promise<boolean> {
  const { event, artists } = parseEvent(b);
  return repo.updateEvent(id, event, artists, editor.id);
}

function parseEvent(b: Body) {
  const title = clean(b.title, 120);
  const venue = clean(b.venue, 120);
  const city = clean(b.city, 80);
  const givenCountry = clean(b.country, 80);
  const country = givenCountry && (countryName(givenCountry) || bad("pickCountryFromList"));
  const timezone = validZone(b.timezone) ?? bad("pickEventTimezone");
  const parts = typeof b.when === "string" ? b.when.split("T", 3) : [];
  if (parts.length !== 2) bad("venueCityDateRequired");
  const [day, time] = parts;
  const startsAt = wallTime(day, time, timezone) ?? bad("venueCityDateRequired");
  const given: unknown[] = Array.isArray(b.artists) ? b.artists : String(b.artists || "").split(",");
  const artists = given
    .map((a) => clean(a))
    .filter(Boolean)
    .slice(0, 20);
  if (!venue || !city) bad("venueCityDateRequired");
  const headliner = artists[0] ?? bad("addLeastOneArtistLine");
  const url = clean(b.url, 300);
  if (url && !/^https?:\/\//i.test(url)) bad("linkMustStartHttpHttps");
  const description = String(b.description || "")
    .trim()
    .slice(0, 3000);
  const event = {
    title: title || `${headliner} at ${venue}`,
    venue,
    city,
    country,
    startsAt,
    timezone,
    description,
    url,
  };
  return { event, artists };
}

export async function eventPage(id: number, viewer: Viewer | null): Promise<EventPage> {
  const [e] = await repo.listEvents({ id }, viewer?.id, "asc", 1);
  if (!e) return missing("eventNotFound");
  const [details, going, interested, shoutTotal] = await Promise.all([
    repo.eventDetails(e.id),
    repo.attendees(e.id, "going"),
    repo.attendees(e.id, "interested"),
    shoutCount("event", e.id),
  ]);
  if (!details) return missing("eventNotFound");
  return {
    ...e,
    ...details,
    attendees: { going, interested },
    mine: !!viewer && viewer.username === e.creator,
    shoutCount: shoutTotal,
  };
}
