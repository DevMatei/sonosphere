import { asc, eq, inArray } from "drizzle-orm";
import type { EventArtist } from "../../shared/events";
import { db } from "../db/client";
import { artists, eventArtists } from "../db/schema";

export async function eventLineups(eventIds: number[]): Promise<Map<number, EventArtist[]>> {
  const artistsByEvent = new Map<number, EventArtist[]>();
  if (!eventIds.length) return artistsByEvent;

  const lineup = await db
    .select({ eventId: eventArtists.eventId, name: artists.name, image: artists.imageId })
    .from(eventArtists)
    .innerJoin(artists, eq(artists.id, eventArtists.artistId))
    .where(inArray(eventArtists.eventId, eventIds))
    .orderBy(asc(eventArtists.eventId), asc(eventArtists.position));

  for (const { eventId, ...artist } of lineup) {
    const eventLineup = artistsByEvent.get(eventId);
    if (eventLineup) eventLineup.push(artist);
    else artistsByEvent.set(eventId, [artist]);
  }
  return artistsByEvent;
}
