export const EVENT_CHANGE = "eventChange";

export type EventSchedule = { startsAt: number; timezone: string | null; timeKnown: boolean };
export type EventLocation = { venue: string; city: string; country: string };

export type EventNotice = {
  eventId: number;
  title: string;
  cancelled?: boolean;
  schedule?: [EventSchedule, EventSchedule];
  location?: [EventLocation, EventLocation];
};

export const eventNoticePath = (notice: EventNotice) => (notice.cancelled ? "/events" : `/event/${notice.eventId}`);

export function eventNoticeDetails(notice: EventNotice, locale: string) {
  const date = ({ startsAt, timezone, timeKnown }: EventSchedule) => {
    const options: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeZone: timezone ?? "UTC" };
    if (timeKnown) options.timeStyle = "short";
    const value = new Date(startsAt * 1000);
    const shown = new Intl.DateTimeFormat(locale, options).format(value);
    return timeKnown && timezone ? `${shown} (${timezone})` : shown;
  };
  const place = ({ venue, city, country }: EventLocation) => [venue, city, country].filter(Boolean).join(", ");
  return { schedule: notice.schedule?.map(date), location: notice.location?.map(place) };
}
