import { Ico } from "../icons";
import { lazy, useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { Button, Input, Select, Textarea, useConfirm } from "../kit";
import { Markdown } from "../md";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, eventTime, invalidate, num, qs, TITLES, useApi, useAuth, useParam, userUrl, useTitle } from "../lib";
import type {
  Attendance,
  AttendResult,
  EventCreated,
  EventList as Events,
  EventOk,
  EventPage as EventData,
} from "../../shared/events";
import { Async, Pager, Section, Stat, useAction } from "../ui/base";
import { EventList } from "../ui/events";
import { Grid, UserList } from "../ui/lists";
import { ReportButton, Shoutbox } from "../ui/shoutbox";
import { DatePicker } from "../datepicker";
import { Hero } from "./music/shared";
import { countryName } from "../../shared/countries";
import { t, tx } from "../i18n";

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

// The place fields carry every flag, so only the add form loads them.
const PlaceInput = lazy(() => import("../ui/country").then((m) => ({ default: m.PlaceInput })));
const CountryInput = lazy(() => import("../ui/country").then((m) => ({ default: m.CountryInput })));

type NearPlace = { country: string; city: string };
const NEAR_KEY = "spin.events.near";

function storedPlace(): NearPlace | null {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(NEAR_KEY) || "null");
    if (v && typeof v === "object" && "country" in v && typeof v.country === "string" && v.country)
      return { country: v.country, city: "city" in v && typeof v.city === "string" ? v.city : "" };
  } catch {}
  return null;
}

function NearNote({ near, onPick }: { near: Events["near"]; onPick: (p: NearPlace | null) => void }) {
  const [editing, setEditing] = useState(false);
  const [country, setCountry] = useState(near?.manual ? near.country : "");
  const [city, setCity] = useState(near?.manual ? near.city : "");
  const place = near ? (near.city ? `${near.city}, ${near.country}` : near.country) : "";
  let line = t("events.nearUnknown");
  if (near?.manual) line = t(near.wide ? "events.nearPickedWide" : "events.nearPicked", { place });
  else if (near) line = t(near.wide ? "events.nearWide" : "events.near", { place });
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!country.trim()) return;
    onPick({ country: country.trim(), city: city.trim() });
    setEditing(false);
  };
  return (
    <div className="near-note">
      <p className="muted small">
        {line}{" "}
        <Button kind="link small" onClick={() => setEditing(!editing)}>
          {t("events.changePlace")}
        </Button>
        {near?.manual && (
          <>
            {" · "}
            <Button kind="link small" onClick={() => onPick(null)}>
              {t("events.useConnection")}
            </Button>
          </>
        )}
      </p>
      {editing && (
        <form className="form card near-form" onSubmit={save}>
          <div className="row">
            <label className="grow">
              {t("events.country")}
              <CountryInput value={country} onChange={setCountry} />
            </label>
            <label className="grow">
              {t("events.cityOptional")}
              <Input value={city} onChange={(e) => setCity(e.target.value)} maxLength={80} />
            </label>
          </div>
          <div>
            <Button kind="btn small">{t("events.showEventsThere")}</Button>
          </div>
        </form>
      )}
    </div>
  );
}

export function EventsPage() {
  const [sp, setSp] = useSearchParams();
  const { me } = useAuth();
  const [when, setWhen] = useParam("when", "upcoming");
  const [mine, setMine] = useParam("mine");
  const [term, setTerm] = useParam("q");
  const [text, setText] = useState(term);
  useEffect(() => setText(term), [term]);
  const [saved, setSaved] = useState(storedPlace);
  // a place in the link wins, then one picked before on this device, then the connection's
  const picked = sp.get("country") ? { country: sp.get("country")!, city: sp.get("city") || "" } : saved;
  const at = when === "near" ? picked : null;
  const q = useApi<Events>(
    `/events${qs({ when: when === "upcoming" ? undefined : when, mine, q: term, page: sp.get("page"), country: at?.country, city: at?.city || undefined })}`
  );
  const pickPlace = (p: NearPlace | null) => {
    try {
      if (p) localStorage.setItem(NEAR_KEY, JSON.stringify(p));
      else localStorage.removeItem(NEAR_KEY);
    } catch {}
    setSaved(p);
    setSp(
      (prev) => {
        const n = new URLSearchParams(prev);
        n.delete("country");
        n.delete("city");
        n.delete("page");
        return n;
      },
      { preventScrollReset: true }
    );
  };
  useTitle(TITLES.events);

  const filter = (e: FormEvent) => {
    e.preventDefault();
    setTerm(text.trim());
  };

  return (
    <div className="wrap page">
      <div className="toolbar">
        <h1 className="page-title">{t("events.title")}</h1>
        <Button kind="btn" href="/events/add">
          <Ico.Plus /> {t("events.addEvent")}
        </Button>
      </div>
      <div className="toolbar">
        <nav className="tabs sub">
          <Button kind={when !== "past" && when !== "near" ? "active" : ""} onClick={() => setWhen("upcoming")}>
            {t("events.upcoming")}
          </Button>
          <Button kind={when === "near" ? "active" : ""} onClick={() => setWhen("near")}>
            {t("events.nearYou")}
          </Button>
          <Button kind={when === "past" ? "active" : ""} onClick={() => setWhen("past")}>
            {t("events.past")}
          </Button>
        </nav>
        <form className="inline-form" onSubmit={filter}>
          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t("events.filterPlaceholder")}
            aria-label={t("events.filterLabel")}
          />
          <Button kind="btn ghost small">{t("events.filter")}</Button>
          {me && (
            <label className="check">
              <Input type="checkbox" checked={!!mine} onChange={(e) => setMine(e.target.checked ? "1" : "")} />{" "}
              {t("events.artistsIListenTo")}
            </label>
          )}
        </form>
      </div>
      <Async q={q}>
        {(d) => (
          <>
            {when === "near" && <NearNote key={d.near?.country} near={d.near} onPick={pickPlace} />}
            <EventList items={d.items} />
            <Pager total={d.total} limit={d.limit} />
          </>
        )}
      </Async>
    </div>
  );
}

const SOURCES: Record<string, string> = { musicbrainz: "MusicBrainz", ticketmaster: "Ticketmaster" };

function Source({ e }: { e: EventData }) {
  const site = SOURCES[e.source];
  const out = (label: string) => (
    <a href={e.url} target="_blank" rel="nofollow noopener noreferrer">
      {label} <Ico.External />
    </a>
  );
  if (site) {
    const label = t("events.listedOn", { source: site });
    return <p className="event-source">{e.url ? out(label) : <span className="muted">{label}</span>}</p>;
  }
  const user = e.creator ? (
    <Link to={userUrl(e.creator)}>
      <Username name={e.creator} />
    </Link>
  ) : (
    t("events.deletedUser")
  );
  return (
    <p className="event-source">
      <span className="muted">{tx("events.addedBy", { user })}</span>
      {e.url && out(t("events.tickets"))}
    </p>
  );
}

export function EventPage() {
  const id = useParams().id;
  const q = useApi<EventData>(`/event/${id}`);
  const { me } = useAuth();
  const nav = useNavigate();
  const c = useConfirm();
  useTitle(q.error?.status === 404 ? TITLES.notFound : q.data?.title);

  const attending = useAction();
  const attend = (status: Attendance | null) => {
    if (!me) return nav("/login");
    attending.run(async () => {
      await api<AttendResult>(`/event/${id}/attend`, { body: { status } });
      q.reload();
    });
  };

  const askDelete = () =>
    c.ask({
      title: t("events.deleteConfirm"),
      action: t("events.deleteEvent"),
      danger: true,
      run: () => api<EventOk>(`/event/${id}`, { method: "DELETE" }).then(() => nav("/events")),
    });

  return (
    <Async q={q}>
      {(e) => {
        const going = e.status === "going";
        const interested = e.status === "interested";
        return (
          <>
            {c.dialog}
            <Hero
              kicker={t("events.event")}
              title={e.title}
              sub={
                <>
                  {eventTime(e)} · {e.venue}, {e.city}
                  {e.country && `, ${e.country}`}
                </>
              }
              stats={
                <>
                  <Stat label={t("events.going")} value={num(e.going)} />
                  <Stat label={t("events.interested")} value={num(e.interested)} />
                </>
              }
              actions={
                <>
                  <Button
                    kind={going ? "btn" : "btn ghost"}
                    loading={attending.busy}
                    onClick={() => attend(going ? null : "going")}
                  >
                    {going ? (
                      <>
                        <Ico.Check /> {t("events.going")}
                      </>
                    ) : (
                      t("events.imGoing")
                    )}
                  </Button>
                  <Button
                    kind={interested ? "btn" : "btn ghost"}
                    loading={attending.busy}
                    onClick={() => attend(interested ? null : "interested")}
                  >
                    {interested ? (
                      <>
                        <Ico.Check /> {t("events.interested")}
                      </>
                    ) : (
                      t("events.interested")
                    )}
                  </Button>
                  {e.mine ? (
                    <>
                      <Button kind="btn ghost" href={`/event/${e.id}/edit`}>
                        <Ico.Edit /> {t("events.editEvent")}
                      </Button>
                      <Button kind="btn ghost" onClick={askDelete}>
                        {t("events.deleteEvent")}
                      </Button>
                    </>
                  ) : (
                    <ReportButton type="event" id={e.id} kind="btn ghost" />
                  )}
                </>
              }
            />
            <div className="wrap page">
              {attending.note}
              <div className="cols">
                <div className="main">
                  <Section title={t("events.lineup")}>
                    <Grid kind="artist" cols={4} items={e.artists} />
                  </Section>
                  {e.description && (
                    <Section title={t("events.details")}>
                      <Markdown text={e.description} />
                    </Section>
                  )}
                  <Section title={t("events.wall")}>
                    <Shoutbox type="event" id={e.id} />
                  </Section>
                </div>
                <aside className="side">
                  <Source e={e} />
                  <Section title={t("events.goingCount", { count: e.going })}>
                    {e.attendees.going.length ? (
                      <UserList items={e.attendees.going} avatar={40} />
                    ) : (
                      <p className="muted">{t("events.nobodyYet")}</p>
                    )}
                  </Section>
                  <Section title={t("events.interestedCount", { count: e.interested })}>
                    {e.attendees.interested.length ? (
                      <UserList items={e.attendees.interested} avatar={40} />
                    ) : (
                      <p className="muted">{t("events.nobodyYet")}</p>
                    )}
                  </Section>
                </aside>
              </div>
            </div>
          </>
        );
      }}
    </Async>
  );
}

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

export function EventAdd() {
  return <EventForm />;
}

export function EventEdit() {
  const id = useParams().id;
  const q = useApi<EventData>(`/event/${id}`);
  return (
    <Async q={q}>
      {(e) =>
        e.mine ? (
          <EventForm event={e} />
        ) : (
          <div className="wrap page narrow">
            <p className="muted">{t("events.onlyCreatorEdit")}</p>
          </div>
        )
      }
    </Async>
  );
}

function EventForm({ event }: { event?: EventData }) {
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
import { Username } from "../ui/username";
