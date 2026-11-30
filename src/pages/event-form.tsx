import { lazy, useState, type ChangeEvent, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { countryName } from "../../shared/countries";
import type { EventCreated, EventOk, EventPage as EventData } from "../../shared/events";
import { DatePicker } from "../datepicker";
import { t } from "../i18n";
import { Button, Input, Select, Textarea } from "../kit";
import { api, invalidate, TITLES, useTitle } from "../lib";
import { useAction } from "../ui/base";

// Acts that would plausibly share a bill, one picked per page load for the placeholder.
const LINEUPS = [
  "Jane Remover, underscores",
  "SpaceGhostPurrp, Metro Zu",
  "Ruben Slikk, Lofty305",
  "Nell, Ruben Slikk",
  "Lana Del Rey, Frank Ocean",
  "Ariana Grande, Lana Del Rey",
];
const LINEUP_HINT = LINEUPS[Math.floor(Math.random() * LINEUPS.length)];

const PlaceInput = lazy(() => import("../ui/country").then((m) => ({ default: m.PlaceInput })));
const CountryInput = lazy(() => import("../ui/country").then((m) => ({ default: m.CountryInput })));

const ZONES: [string, string][] = Intl.supportedValuesOf("timeZone").map((z) => [z, z.replaceAll("_", " ")]);

/** The event's wall-clock time in its own zone, in the shape the date picker uses. */
function eventWallTime(e: EventData): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: e.timezone ?? undefined,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(e.startsAt * 1000));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

export function EventForm({ event }: { event?: EventData }) {
  const [f, setF] = useState({
    artists: event?.artists.map((a) => a.name).join(", ") ?? "",
    title: event?.title ?? "",
    venue: event?.venue ?? "",
    city: event?.city ?? "",
    country: event ? countryName(event.country) || event.country : "",
    when: event ? eventWallTime(event) : "",
    timezone: event?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
    url: event?.url ?? "",
    description: event?.description ?? "",
  });
  const act = useAction();
  const nav = useNavigate();
  const set = (k: keyof typeof f) => (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setF({ ...f, [k]: e.target.value });
  useTitle(event ? TITLES.editEvent : TITLES.addEvent);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    act.run(async () => {
      if (!f.when) throw new Error(t("events.pickDate"));
      if (event) {
        await api<EventOk>(`/event/${event.id}`, { method: "PATCH", body: f });
        invalidate(`/event/${event.id}`);
        nav(`/event/${event.id}`);
      } else {
        const r = await api<EventCreated>("/events", { body: f });
        nav(`/event/${r.id}`);
      }
    });
  };

  return (
    <div className="wrap page narrow">
      <h1 className="page-title">{t(event ? "events.editAnEvent" : "events.addAnEvent")}</h1>
      <form className="form card" onSubmit={submit}>
        <label>
          {t("events.lineupLabel")}
          <Input value={f.artists} onChange={set("artists")} required placeholder={LINEUP_HINT} />
        </label>
        <label>
          {t("events.titleOptional")}
          <Input value={f.title} onChange={set("title")} maxLength={120} placeholder={t("events.titlePlaceholder")} />
        </label>
        <label>
          {t("events.venue")}
          <PlaceInput
            field="venue"
            value={f.venue}
            onChange={(v) => setF((p) => ({ ...p, venue: v }))}
            required
            maxLength={120}
            onPick={(pl) =>
              setF((p) => ({ ...p, city: p.city || pl.city || "", country: p.country || pl.country || "" }))
            }
          />
        </label>
        <div className="row">
          <label className="grow">
            {t("events.city")}
            <PlaceInput
              field="city"
              value={f.city}
              onChange={(v) => setF((p) => ({ ...p, city: v }))}
              required
              maxLength={80}
              onPick={(pl) => setF((p) => ({ ...p, country: p.country || pl.country || "" }))}
            />
          </label>
          <label className="grow">
            {t("events.country")}
            <CountryInput eventCounts value={f.country} onChange={(v) => setF((p) => ({ ...p, country: v }))} />
          </label>
        </div>
        <label>
          {t("events.dateTime")}
          <DatePicker
            time
            label={t("events.dateTime")}
            value={f.when}
            onChange={(v) => setF({ ...f, when: v })}
            defaultTime="20:00"
          />
        </label>
        <label>
          {t("events.timeZone")}
          <Select
            label={t("events.timeZone")}
            value={f.timezone}
            onChange={(v) => setF((p) => ({ ...p, timezone: v }))}
            options={ZONES}
          />
        </label>
        <label>
          {t("events.linkOptional")}
          <Input type="url" value={f.url} onChange={set("url")} placeholder="https://" />
        </label>
        <label>
          {t("events.descriptionOptional")}
          <Textarea rows={4} value={f.description} onChange={set("description")} maxLength={3000} />
        </label>
        {act.note}
        <Button kind="btn" loading={act.busy}>
          {t(event ? "events.saveChanges" : "events.addEvent")}
        </Button>
      </form>
    </div>
  );
}
