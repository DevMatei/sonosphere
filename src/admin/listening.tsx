import { useState } from "react";
import type { ListeningInvestigation, ListeningPair, ListeningPlay } from "../../shared/listening-evidence";
import { locale } from "../i18n";
import { Button, Input } from "../kit";
import { date, dateTime, dur, num, qs, useApi } from "../lib";
import { Async, Stat } from "../ui/base";
import { COMPACT_TABLE, SCROLL, TILES } from "./common";
import { t } from "./i18n";

const SHOWN = 100;

type Row = { play: ListeningPlay; gap?: number; minimum?: number };

function runsOf(pairs: ListeningPair[]) {
  const runs: Row[][] = [];
  for (const p of pairs
    .slice(0, SHOWN)
    .toSorted((a, b) => a.current.at - b.current.at || a.current.id - b.current.id)) {
    const run = runs.at(-1);
    const next = { play: p.current, gap: p.gap, minimum: p.minimum };
    if (run && run.at(-1)?.play.id === p.previous.id) run.push(next);
    else runs.push([{ play: p.previous }, next]);
  }
  return runs;
}

const clock = (at: number) =>
  new Date(at * 1000).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function PlayRow({ row, previous }: { row: Row; previous?: ListeningPlay }) {
  const { play, gap, minimum } = row;
  const flagged = gap !== undefined && minimum !== undefined;
  return (
    <tr className={flagged ? "listening-flagged" : undefined}>
      <td className="num">
        <time dateTime={new Date(play.at * 1000).toISOString()}>{clock(play.at)}</time>
      </td>
      <td>
        <b>{play.title}</b>
        <div className="muted">
          {play.artistName}
          {play.albumTitle && ` · ${play.albumTitle}`}
        </div>
      </td>
      <td>
        <span className={previous && previous.source !== play.source ? "listening-switch" : undefined}>
          {play.source}
        </span>
      </td>
      <td className="num">
        {play.duration && play.duration > 0 ? dur(play.duration) : t("admin.listeningUnknownLength")}
      </td>
      <td className="num">
        {flagged && (
          <>
            <b className="listening-short">{t("admin.listeningShortBy", { seconds: minimum - gap })}</b>
            <div className="muted">{t("admin.listeningGapOf", { gap, minimum })}</div>
          </>
        )}
      </td>
    </tr>
  );
}

function Pairs({ pairs }: { pairs: ListeningPair[] }) {
  const runs = runsOf(pairs);
  return (
    <div className={`listening-pairs ${SCROLL}`}>
      <table className={COMPACT_TABLE}>
        <thead>
          <tr>
            <th className="num">{t("admin.listeningTime")}</th>
            <th>{t("admin.listeningTrack")}</th>
            <th>{t("admin.listeningSourceLabel")}</th>
            <th className="num">{t("admin.listeningLength")}</th>
            <th className="num">{t("admin.listeningGapLabel")}</th>
          </tr>
        </thead>
        {runs.map((run) => {
          const first = run[0].play;
          const last = run.at(-1)?.play ?? first;
          return (
            <tbody key={first.id} className="listening-run">
              <tr>
                <th colSpan={5}>
                  {t("admin.listeningRun", {
                    date: date(first.at),
                    count: run.length,
                    span: dur(last.at - first.at) || "0:00",
                  })}
                </th>
              </tr>
              {run.map((row, i) => (
                <PlayRow key={row.play.id} row={row} previous={run[i - 1]?.play} />
              ))}
            </tbody>
          );
        })}
      </table>
      {pairs.length > SHOWN && <p className="small">{t("admin.listeningLimit")}</p>}
    </div>
  );
}

const localDate = (at: number) => {
  const d = new Date(at * 1000);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

function RangeForm({
  from,
  to,
  onSearch,
}: {
  from: number;
  to: number;
  onSearch: (range: { from: number; to: number }) => void;
}) {
  return (
    <form
      className="listening-range"
      onSubmit={(e) => {
        e.preventDefault();
        const fields = new FormData(e.currentTarget);
        onSearch({
          from: Math.floor(new Date(String(fields.get("from"))).getTime() / 1000),
          to: Math.floor(new Date(String(fields.get("to"))).getTime() / 1000),
        });
      }}
    >
      <label>
        {t("admin.listeningFrom")}
        <Input name="from" type="datetime-local" required defaultValue={localDate(from)} />
      </label>
      <label>
        {t("admin.listeningTo")}
        <Input name="to" type="datetime-local" required defaultValue={localDate(to)} />
      </label>
      <Button kind="btn ghost small" type="submit">
        {t("admin.search")}
      </Button>
    </form>
  );
}

function Investigation({ id }: { id: number }) {
  const [range, setRange] = useState<{ from?: number; to?: number }>({});
  const q = useApi<ListeningInvestigation>(`/admin/reports/${id}/listening${qs(range)}`);
  return (
    <Async q={q}>
      {(d) => (
        <div className="listening-investigation">
          <p className="small">{t("admin.listeningCaution")}</p>
          <details className="small">
            <summary>{t("admin.listeningHow")}</summary>
            <p>{t("admin.listeningRule")}</p>
            <p>{t("admin.listeningSample")}</p>
          </details>
          <h3>{t("admin.listeningCaptured")}</h3>
          {d.captured ? (
            <>
              <div className={TILES}>
                <Stat
                  label={t("admin.listeningScoreLabel")}
                  value={num(Math.round(d.captured.score))}
                  hint={t("admin.listeningPoints", { points: d.captured.points, weight: d.captured.weight })}
                />
                <Stat label={t("admin.listeningGaps")} value={num(d.captured.count)} />
                <Stat
                  label={t("admin.listeningWindow")}
                  value={dateTime(d.captured.from)}
                  hint={dateTime(d.captured.to)}
                />
                <Stat label={t("admin.listeningCapturedAt")} value={dateTime(d.captured.capturedAt)} />
              </div>
              <Pairs pairs={d.captured.pairs} />
            </>
          ) : (
            <p>{t("admin.listeningLegacy")}</p>
          )}
          <h3>{t("admin.listeningReconstruct")}</h3>
          <p className="small muted">{t("admin.listeningRangeHelp")}</p>
          <RangeForm key={`${d.from}:${d.to}`} from={d.from} to={d.to} onSearch={setRange} />
          {d.pairs.length ? <Pairs pairs={d.pairs} /> : <p>{t("admin.listeningNone")}</p>}
        </div>
      )}
    </Async>
  );
}

export function ListeningInvestigationView({ id }: { id: number }) {
  const [open, setOpen] = useState(false);
  return (
    <section>
      <Button kind="btn ghost small" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t("admin.listeningInspect")}
      </Button>
      {open && <Investigation id={id} />}
    </section>
  );
}
