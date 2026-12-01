import { Suspense, useState } from "react";
import { Link } from "react-router-dom";
import type { ComparisonPeriod, ReportComparison } from "../../../shared/listening";
import { t } from "../../i18n";
import { Spinner } from "../../icons";
import { Button, Input } from "../../kit";
import { artistUrl, clock, date, num, qs, useApi } from "../../lib";
import { Async, Section, Stat } from "../../ui/base";
import { Grid } from "../../ui/lists";

const calendarDate = (value: string) => date(Date.parse(value) / 1000, { timeZone: "UTC" });

function RangeFields({ period, today }: { period: "baseline" | "compared"; today: string }) {
  return (
    <fieldset>
      <legend>{period === "baseline" ? t("user.comparisonBaseline") : t("user.comparisonCompared")}</legend>
      <div className="row">
        <label>
          {t("user.comparisonFrom")}
          <Input type="date" name={`${period}From`} min="1970-01-01" max={today} required />
        </label>
        <label>
          {t("user.comparisonTo")}
          <Input type="date" name={`${period}To`} min="1970-01-01" max={today} required />
        </label>
      </div>
    </fieldset>
  );
}

function Volume({ period, label }: { period: ComparisonPeriod; label: string }) {
  const minutes = Math.round(period.listeningSeconds / 60);
  const range = t("user.comparisonRange", { from: calendarDate(period.from), to: calendarDate(period.to) });
  return (
    <div>
      <h4>{label}</h4>
      <p className="muted">{range}</p>
      <div className="stats boxed">
        <Stat label={t("user.statScrobbles")} value={num(period.playcount)} />
        <Stat
          label={t("user.listeningTime")}
          value={t("user.hoursMinutes", { hours: Math.floor(minutes / 60), mins: minutes % 60 })}
        />
      </div>
      <h4>{t("user.newDiscoveries", { count: period.newArtists.count })}</h4>
      {period.newArtists.items.length ? (
        <Grid kind="artist" cols={3} items={period.newArtists.items} />
      ) : (
        <p className="muted">{t("user.comparisonNoDiscoveries")}</p>
      )}
    </div>
  );
}

function ComparisonResults({ path }: { path: string }) {
  const q = useApi<ReportComparison>(path);
  return (
    <Async q={q}>
      {({ baseline, compared, movers }) => (
        <>
          <Section title={t("user.comparisonVolume")}>
            <div className="cols even">
              <Volume period={baseline} label={t("user.comparisonBaseline")} />
              <Volume period={compared} label={t("user.comparisonCompared")} />
            </div>
          </Section>
          <Section title={t("user.comparisonMovers")}>
            {movers.length ? (
              <table className="chartlist">
                <thead>
                  <tr>
                    <th scope="col">{t("music.artist")}</th>
                    <th scope="col">{t("user.comparisonBaselineRank")}</th>
                    <th scope="col">{t("user.comparisonComparedRank")}</th>
                  </tr>
                </thead>
                <tbody>
                  {movers.map((artist) => (
                    <tr key={artist.id}>
                      <th scope="row">
                        <Link to={artistUrl(artist.name)}>{artist.name}</Link>
                      </th>
                      <td>{num(artist.baselineRank)}</td>
                      <td>{num(artist.comparedRank)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="muted">{t("user.comparisonNoMovers")}</p>
            )}
          </Section>
        </>
      )}
    </Async>
  );
}

export function CompareReports({ name }: { name: string }) {
  const [path, setPath] = useState<string | null>(null);
  const now = new Date();
  const today = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  return (
    <>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          const fields = new FormData(e.currentTarget);
          const ranges = Object.fromEntries([...fields].map(([key, value]) => [key, String(value)]));
          setPath(`/user/report-comparison${qs({ name, ...ranges, ...clock() })}`);
        }}
      >
        <div className="cols even w-full">
          <RangeFields period="baseline" today={today} />
          <RangeFields period="compared" today={today} />
        </div>
        <Button type="submit" kind="btn">
          {t("user.compareReports")}
        </Button>
      </form>
      <Suspense key={path} fallback={<Spinner />}>
        {path && <ComparisonResults path={path} />}
      </Suspense>
    </>
  );
}
