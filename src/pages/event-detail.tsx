import { Link, useNavigate, useParams } from "react-router-dom";
import type { Attendance, AttendResult, EventOk, EventPage as EventData } from "../../shared/events";
import { ExternalIcon, CheckIcon, EditIcon } from "../icons";
import { t, tx } from "../i18n";
import { Button, useConfirm } from "../kit";
import { api, eventTime, num, TITLES, useApi, useAuth, userUrl, useTitle } from "../lib";
import { Markdown } from "../md";
import { Async, Section, Stat, useAction } from "../ui/base";
import { eventLocation } from "../ui/events";
import { Grid, UserList } from "../ui/lists";
import { ReportButton, Shoutbox } from "../ui/shoutbox";
import { Username } from "../ui/username";
import { Hero } from "./music/shared";

const SOURCES: Record<string, string> = { musicbrainz: "MusicBrainz", ticketmaster: "Ticketmaster" };

function Source({ e }: { e: EventData }) {
  const site = SOURCES[e.source];
  const out = (label: string) => (
    <a href={e.url} target="_blank" rel="nofollow noopener noreferrer">
      {label} <ExternalIcon />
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
        const location = eventLocation(e);
        return (
          <>
            {c.dialog}
            <Hero
              kicker={t("events.event")}
              title={e.title}
              sub={
                <>
                  {eventTime(e)}
                  {location && " · "}
                  {location}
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
                        <CheckIcon /> {t("events.going")}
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
                        <CheckIcon /> {t("events.interested")}
                      </>
                    ) : (
                      t("events.interested")
                    )}
                  </Button>
                  <Button kind="btn ghost" href={`/api/event/${e.id}/calendar.ics`} download>
                    {t("events.downloadCalendar")}
                  </Button>
                  {e.mine ? (
                    <>
                      <Button kind="btn ghost" href={`/event/${e.id}/edit`}>
                        <EditIcon /> {t("events.editEvent")}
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
