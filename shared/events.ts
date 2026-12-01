import type { Paging, PublicUser } from "./users";

export type Attendance = "going" | "interested";
export type EventArtist = { name: string; image: string | null };
export type EventSummary = {
  id: number;
  title: string;
  venue: string;
  city: string;
  country: string;
  startsAt: number;
  /** IANA zone of the venue; null when unknown */
  timezone: string | null;
  /** false when only the date is known */
  timeKnown: boolean;
  creator: string | null;
  source: string;
  going: number;
  interested: number;
  status: Attendance | null;
  artists: EventArtist[];
};
export type EventList = {
  items: EventSummary[];
  total: number;
  /** `manual` when the place was picked by hand rather than read from the connection */
  near?: { city: string; country: string; wide: boolean; manual: boolean } | null;
} & Paging;
export type UserEvents = { items: EventSummary[] };
export type EventPage = EventSummary & {
  description: string;
  url: string;
  attendees: Record<Attendance, PublicUser[]>;
  mine: boolean;
  shoutCount: number;
};

export type EventCreated = { id: number };
export type EventOk = { ok: true };
export type AttendResult = { status: Attendance | null };
export type EventPlace = { name: string; count: number; city?: string; country?: string };
export type EventPlaces = { items: EventPlace[] };

// An unanchored pattern needs an extractable trigram to avoid scanning the index.
export const canSuggestEventPlace = (query: string) => /[\p{L}\p{N}]{3}/u.test(query);
