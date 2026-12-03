import { lazy, useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import type { EventList as Events } from "../../shared/events";
import { PlusIcon } from "../icons";
import { t, tx } from "../i18n";
import { Button, Input } from "../kit";
import { qs, TITLES, useApi, useAuth, useParam, useTitle } from "../lib";
import { logger } from "../../shared/log";
import { Async, Pager } from "../ui/base";
import { CountryLabel } from "../ui/country-label";
import { EventCalendar } from "../ui/event-calendar";
import { EventList } from "../ui/events";

const CountryInput = lazy(() => import("../ui/country").then((m) => ({ default: m.CountryInput })));
const PlaceInput = lazy(() => import("../ui/country").then((m) => ({ default: m.PlaceInput })));

type NearPlace = { country: string; city: string };
const log = logger("events");
const NEAR_KEY = "spin.events.near";

function storedPlace(): NearPlace | null {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(NEAR_KEY) || "null");
    if (v && typeof v === "object" && "country" in v && typeof v.country === "string" && v.country)
      return { country: v.country, city: "city" in v && typeof v.city === "string" ? v.city : "" };
  } catch (e) {
    log.debug("could not read saved event location", { error: e });
  }
  return null;
}

function NearNote({
  near,
  picked,
  onPick,
}: {
  near: Events["near"];
  picked: NearPlace | null;
  onPick: (p: NearPlace | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [country, setCountry] = useState("");
  const [city, setCity] = useState("");
  let line: React.ReactNode = t("events.nearUnknown");
  if (near) {
    const place = (
      <>
        {near.city && `${near.city}, `}
        <CountryLabel country={near.country} />
      </>
    );
    const message = near.manual
      ? near.wide
        ? "events.nearPickedWide"
        : "events.nearPicked"
      : near.wide
        ? "events.nearWide"
        : "events.near";
    line = tx(message, { place });
  }
  const toggle = () => {
    if (!editing) {
      setCountry(picked?.country ?? "");
      setCity(picked?.city ?? "");
    }
    setEditing(!editing);
  };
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
        <Button kind="link small" onClick={toggle}>
          {t(near ? "events.changePlace" : "events.choosePlace")}
        </Button>
        {picked && (
          <>
            {" · "}
            <Button
              kind="link small"
              onClick={() => {
                setEditing(false);
                onPick(null);
              }}
            >
              {t("events.useConnection")}
            </Button>
          </>
        )}
      </p>
      {editing && (
        <form className="form card near-form" onSubmit={save}>
          <div className="row">
            <label className="grow">
              {t("events.cityOptional")}
              <PlaceInput
                field="city"
                label={t("events.cityOptional")}
                value={city}
                onChange={setCity}
                onPick={(p) => {
                  if (p.country) setCountry(p.country);
                }}
                maxLength={80}
              />
            </label>
            <label className="grow">
              {t("events.country")}
              <CountryInput eventCounts value={country} onChange={setCountry} />
            </label>
          </div>
          <div>
            <Button kind="btn small" disabled={!country.trim()}>
              {t("events.showEventsThere")}
            </Button>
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
    } catch (e) {
      log.debug("could not save event location", { error: e });
    }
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
          <PlusIcon /> {t("events.addEvent")}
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
      {me && !me.impersonating && <EventCalendar key={me.id} />}
      <Async q={q}>
        {(d) => (
          <>
            {when === "near" && <NearNote near={d.near} picked={picked} onPick={pickPlace} />}
            <EventList items={d.items} />
            <Pager total={d.total} limit={d.limit} />
          </>
        )}
      </Async>
    </div>
  );
}
