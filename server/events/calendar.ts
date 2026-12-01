type CalendarEvent = {
  id: number;
  title: string;
  venue: string;
  city: string;
  country: string;
  startsAt: number;
  timezone: string | null;
  timeKnown: boolean;
  createdAt: number;
  description: string;
};

const dateTime = (seconds: number) => new Date(seconds * 1000).toISOString().replace(/[-:]|\.\d{3}/g, "");

function text(value: string): string {
  return value
    .replace(/\r\n?|\n/g, "\n")
    .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, "")
    .replace(/[\\,;\n]/g, (char) => (char === "\n" ? "\\n" : `\\${char}`));
}

function fold(line: string): string {
  let result = "";
  let bytes = 0;
  for (const char of line) {
    const size = Buffer.byteLength(char);
    if (bytes + size > 75) {
      result += "\r\n ";
      bytes = 1;
    }
    result += char;
    bytes += size;
  }
  return result;
}

function start(event: CalendarEvent): string {
  if (event.timeKnown) return `DTSTART:${dateTime(event.startsAt)}`;
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: event.timezone ?? "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(event.startsAt * 1000);
  return `DTSTART;VALUE=DATE:${day.replaceAll("-", "")}`;
}

export function calendar(events: CalendarEvent[], site: URL): string {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Sonosphere//Events//EN", "CALSCALE:GREGORIAN"];
  for (const event of events) {
    lines.push(
      "BEGIN:VEVENT",
      `UID:event-${event.id}@${site.hostname}`,
      `DTSTAMP:${dateTime(event.createdAt)}`,
      start(event),
      `SUMMARY:${text(event.title)}`,
      `LOCATION:${text([event.venue, event.city, event.country].filter(Boolean).join(", "))}`,
      `DESCRIPTION:${text(event.description)}`,
      `URL:${new URL(`/event/${event.id}`, site)}`,
      "END:VEVENT"
    );
  }
  lines.push("END:VCALENDAR", "");
  return lines.map(fold).join("\r\n");
}
