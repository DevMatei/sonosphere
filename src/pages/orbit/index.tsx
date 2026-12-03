import orbitCss from "./orbit.css" with { type: "text" };
import {
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import type { ListeningStats, Report } from "../../../shared/listening";
import { type Orbit, type OrbitCard, type OrbitExtras, orbitOf } from "../../../shared/orbit";
import { artistUrl, userUrl } from "../../../shared/paths";
import { CloseIcon, LeftIcon, PauseIcon, PlayIcon, RightIcon } from "../../icons";
import { locale, t } from "../../i18n";
import { clock, imageUrl, num, qs, useApi } from "../../lib";
import { ErrorBox } from "../../ui/base";
import { Mark } from "../../ui/brand";
import { NotFound } from "../notfound";
import { PosterPanel } from "./poster";

type Theme = "sun" | "blue" | "ink" | "paper" | "solar";
type Slide = { id: string; theme: Theme; card?: OrbitCard; hold?: boolean; body: ReactNode };

const DURATION = 6500;
const HOLD_MS = 220;
const NO_EXTRAS: OrbitExtras = { firstTrack: null, topPercent: null, twin: null };

const pct = (v: number) => new Intl.NumberFormat(locale(), { style: "percent", maximumFractionDigits: 1 }).format(v);
const hourName = (h: number) =>
  new Date(Date.UTC(2000, 0, 1, h)).toLocaleTimeString(locale(), { hour: "numeric", timeZone: "UTC" });
const monthName = (year: number, m: number, style: "short" | "long") =>
  new Date(Date.UTC(year, m, 1)).toLocaleDateString(locale(), { month: style, timeZone: "UTC" });
// 1 January 2023 was a Sunday, so day n of that week matches getUTCDay().
const weekdayName = (d: number) =>
  new Date(Date.UTC(2023, 0, 1 + d)).toLocaleDateString(locale(), { weekday: "long", timeZone: "UTC" });
const dayName = (ts: number) => new Date(ts * 1000).toLocaleDateString(locale(), { month: "long", day: "numeric" });
const vars = (v: Record<string, string | number>) => v as CSSProperties;
const plays = (count: number) => t("user.orbitPlaysCount", { count, n: num(count) });

export function FullOrbit() {
  const { name = "", year: yearParam } = useParams();
  const now = new Date().getFullYear();
  const year = yearParam ? Number(yearParam) : now;
  const offset = now - year;
  const valid = Number.isInteger(year) && offset >= 0 && offset <= 50;
  const zone = clock();
  const report = useApi<Report>(valid ? `/user/report${qs({ name, type: "year", offset, ...zone })}` : null);
  const stats = useApi<ListeningStats>(valid ? `/user/stats${qs({ name, offset, ...zone })}` : null);
  const extras = useApi<OrbitExtras>(valid ? `/user/orbit-extras${qs({ name, year, ...zone })}` : null);

  useEffect(() => {
    document.documentElement.classList.add("orbit-on");
    return () => document.documentElement.classList.remove("orbit-on");
  }, []);

  if (!valid) return <NotFound />;
  const error = report.error ?? stats.error;
  const ready = report.data && stats.data;
  return (
    <div className="orbit">
      <style href="orbit" precedence="route">
        {orbitCss}
      </style>
      {error ? (
        <div className="o-empty">
          <ErrorBox error={error} />
        </div>
      ) : ready && report.data!.totals.playcount ? (
        <Story
          key={`${name}/${year}`}
          name={name}
          year={year}
          o={orbitOf(report.data!, stats.data!)}
          x={extras.data ?? NO_EXTRAS}
        />
      ) : ready ? (
        <div className="o-empty">
          <p>{t("user.orbitEmpty", { year })}</p>
          <Link className="o-btn" to={userUrl(name)}>
            {t("user.orbitProfile")}
          </Link>
        </div>
      ) : null}
    </div>
  );
}

function Count({ value, on }: { value: number; on: boolean }) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (!on) return setShown(0);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return setShown(value);
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / 1600);
      setShown(Math.round(value * (1 - (1 - p) ** 3)));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, on]);
  return <>{num(shown)}</>;
}

function Cover({ image, round, label }: { image: string | null; round?: boolean; label: string }) {
  const [broken, setBroken] = useState(false);
  return (
    <div className={`o-cover${round ? " round" : ""}`}>
      {image && !broken ? (
        <img src={imageUrl(image)} alt="" onError={() => setBroken(true)} />
      ) : (
        <span>{label.slice(0, 1).toUpperCase()}</span>
      )}
    </div>
  );
}

const Bars = ({ values, peak, ticks }: { values: number[]; peak: number; ticks: string[] }) => {
  const max = Math.max(1, ...values);
  return (
    <div className="o-bars" aria-hidden="true">
      <div className="o-bars-row">
        {values.map((v, i) => (
          <i key={i} className={i === peak ? "peak" : ""} style={vars({ "--h": Math.max(0.02, v / max), "--i": i })} />
        ))}
      </div>
      <div className="o-ticks">
        {ticks.map((tick) => (
          <span key={tick}>{tick}</span>
        ))}
      </div>
    </div>
  );
};

function slidesFor(name: string, year: number, o: Orbit, x: OrbitExtras, active: string): Slide[] {
  const top = o.topArtists[0];
  const list: Slide[] = [
    {
      id: "intro",
      theme: "sun",
      body: (
        <div className="o-stack">
          <div className="o-planet">
            <Mark />
          </div>
          <p className="o-kicker">@{name}</p>
          <h1 className="o-huge">{t("user.orbitTitle", { year })}</h1>
          <p className="o-sub">{t("user.orbitIntro")}</p>
          <p className="o-hint">{t("user.orbitTapToStart")}</p>
        </div>
      ),
    },
  ];
  if (x.firstTrack) {
    list.push({
      id: "first",
      theme: "ink",
      body: (
        <div className="o-stack center">
          <p className="o-kicker">{t("user.orbitFirstTrack", { year })}</p>
          <div className="o-disc">
            <Cover image={x.firstTrack.image} label={x.firstTrack.title} round />
          </div>
          <h2 className="o-big">{x.firstTrack.title}</h2>
          <p className="o-sub">
            {t("user.orbitFirstTrackSub", { artist: x.firstTrack.artist, date: dayName(x.firstTrack.playedAt) })}
          </p>
        </div>
      ),
    });
  }
  list.push(
    {
      id: "minutes",
      theme: "blue",
      card: "minutes",
      body: (
        <div className="o-stack">
          <p className="o-kicker">{t("user.orbitMinutes")}</p>
          <h2 className="o-huge num">
            <Count value={o.minutes} on={active === "minutes"} />
          </h2>
          <p className="o-sub">{t("user.orbitMinutesSub", { count: Math.floor(o.minutes / 1440) })}</p>
        </div>
      ),
    },
    {
      id: "artistCount",
      theme: "paper",
      body: (
        <div className="o-stack">
          <p className="o-kicker">{t("user.orbitArtists")}</p>
          <h2 className="o-huge num">
            <Count value={o.artists} on={active === "artistCount"} />
          </h2>
          {o.newArtists > 0 && <p className="o-sub">{t("user.orbitArtistsSub", { count: o.newArtists })}</p>}
        </div>
      ),
    }
  );
  if (top) {
    list.push({
      id: "topArtist",
      theme: "ink",
      card: "artist",
      body: (
        <div className="o-stack">
          <div className="o-photo">
            <Cover image={top.image} label={top.name} />
          </div>
          <p className="o-kicker">{t("user.orbitTopArtist")}</p>
          <h2 className="o-big">
            <Link to={artistUrl(top.name)}>{top.name}</Link>
          </h2>
          <p className="o-sub">{t("user.orbitArtistMeta", { plays: num(top.playcount), share: pct(o.topShare) })}</p>
        </div>
      ),
    });
    if (x.topPercent) {
      list.push({
        id: "fan",
        theme: "solar",
        body: (
          <div className="o-stack">
            <p className="o-kicker">{t("user.orbitFanLabel")}</p>
            <h2 className="o-huge">{t("user.orbitTopPercent", { pct: x.topPercent })}</h2>
            <p className="o-sub">{t("user.orbitFan", { pct: x.topPercent, artist: top.name })}</p>
          </div>
        ),
      });
    }
    list.push({
      id: "topArtists",
      theme: "sun",
      card: "artists",
      body: (
        <div className="o-stack">
          <p className="o-kicker">{t("user.orbitTopArtists")}</p>
          <ol className="o-list">
            {o.topArtists.map((a, i) => (
              <li key={a.id} style={vars({ "--i": i })}>
                <b>{i + 1}</b>
                <Cover image={a.image} label={a.name} />
                <span>
                  <strong>{a.name}</strong>
                  <small>{plays(a.playcount)}</small>
                </span>
              </li>
            ))}
          </ol>
        </div>
      ),
    });
  }
  if (o.topTracks.length) {
    list.push({
      id: "topTracks",
      theme: "blue",
      card: "tracks",
      body: (
        <div className="o-stack">
          <p className="o-kicker">{t("user.orbitTopTracks")}</p>
          <ol className="o-list">
            {o.topTracks.map((tr, i) => (
              <li key={tr.id} style={vars({ "--i": i })}>
                <b>{i + 1}</b>
                <Cover image={tr.image} label={tr.title} />
                <span>
                  <strong>{tr.title}</strong>
                  <small>
                    {tr.artist} · {plays(tr.playcount)}
                  </small>
                </span>
              </li>
            ))}
          </ol>
        </div>
      ),
    });
  }
  if (o.topAlbum) {
    list.push({
      id: "album",
      theme: "ink",
      body: (
        <div className="o-stack">
          <div className="o-photo">
            <Cover image={o.topAlbum.image} label={o.topAlbum.title} />
          </div>
          <p className="o-kicker">{t("user.orbitTopAlbum")}</p>
          <h2 className="o-big">{o.topAlbum.title}</h2>
          <p className="o-sub">
            {t("user.orbitTrackMeta", { artist: o.topAlbum.artist, plays: num(o.topAlbum.playcount) })}
          </p>
        </div>
      ),
    });
  }
  list.push(
    {
      id: "month",
      theme: "paper",
      card: "month",
      body: (
        <div className="o-stack top">
          <p className="o-kicker">{t("user.orbitBiggestMonth")}</p>
          <h2 className="o-huge">{monthName(year, o.peakMonth, "long")}</h2>
          <p className="o-sub">{plays(o.months[o.peakMonth] ?? 0)}</p>
          <Bars values={o.months} peak={o.peakMonth} ticks={[0, 3, 6, 9, 11].map((m) => monthName(year, m, "short"))} />
        </div>
      ),
    },
    {
      id: "clock",
      theme: "solar",
      card: "clock",
      body: (
        <div className="o-stack top">
          <p className="o-kicker">{t("user.orbitPeakHour")}</p>
          <h2 className="o-huge">{hourName(o.peakHour)}</h2>
          <p className="o-sub">{t("user.orbitPeakDay", { day: weekdayName(o.peakWeekday) })}</p>
          <Bars values={o.hours} peak={o.peakHour} ticks={[0, 6, 12, 18, 23].map(hourName)} />
        </div>
      ),
    }
  );
  if (o.longestStreak > 1) {
    list.push({
      id: "streak",
      theme: "blue",
      body: (
        <div className="o-stack">
          <p className="o-kicker">{t("user.orbitStreak")}</p>
          <h2 className="o-huge">{t("user.orbitStreakDays", { count: o.longestStreak })}</h2>
          <p className="o-sub">{t("user.orbitActiveDays", { count: o.activeDays })}</p>
        </div>
      ),
    });
  }
  if (x.twin) {
    const twin = x.twin;
    const match = Math.round(twin.match * 100);
    list.push(
      {
        id: "twinIntro",
        theme: "ink",
        body: (
          <div className="o-stack center">
            <div className="o-planet small">
              <Mark />
            </div>
            <h2 className="o-big">{t("user.orbitTwinIntro")}</h2>
          </div>
        ),
      },
      {
        id: "twin",
        theme: "paper",
        card: "twin",
        body: (
          <div className="o-stack center">
            <p className="o-kicker">{t("user.orbitTwinLabel")}</p>
            <div className="o-twins">
              <span className="o-me">
                <Mark />
              </span>
              <Link to={userUrl(twin.username)} className="o-them" aria-label={twin.username}>
                <Cover image={twin.image} label={twin.username} round />
              </Link>
            </div>
            <h2 className="o-big">
              <Link to={userUrl(twin.username)}>@{twin.username}</Link>
            </h2>
            <p className="o-sub">
              {twin.shared.length
                ? t("user.orbitTwinShared", { pct: match, artists: twin.shared.join(", ") })
                : t("user.orbitTwinMatch", { pct: match })}
            </p>
          </div>
        ),
      }
    );
  }
  list.push(
    {
      id: "status",
      theme: "sun",
      card: "status",
      body: (
        <div className="o-stack">
          <p className="o-kicker">{t("user.orbitStatusLabel")}</p>
          <h2 className="o-huge">{t(`user.orbitStatus_${o.status}`)}</h2>
          <p className="o-sub">{t(`user.orbitStatus_${o.status}Sub`)}</p>
        </div>
      ),
    },
    {
      id: "summary",
      theme: "blue",
      card: "summary",
      hold: true,
      body: (
        <div className="o-summary">
          <div className="o-photo">
            <Cover image={top?.image ?? null} label={top?.name ?? name} />
          </div>
          <h2 className="o-big">{t("user.orbitSummary", { year })}</h2>
          <div className="o-cols">
            <div>
              <p className="o-kicker">{t("user.orbitTopArtistsShort")}</p>
              <ol>
                {o.topArtists.map((a) => (
                  <li key={a.id}>{a.name}</li>
                ))}
              </ol>
            </div>
            <div>
              <p className="o-kicker">{t("user.orbitTopSongsShort")}</p>
              <ol>
                {o.topTracks.map((tr) => (
                  <li key={tr.id}>{tr.title}</li>
                ))}
              </ol>
            </div>
            <div>
              <p className="o-kicker">{t("user.orbitMinutesShort")}</p>
              <strong>{num(o.minutes)}</strong>
            </div>
            <div>
              <p className="o-kicker">{t("user.orbitStatusLabel")}</p>
              <strong>{t(`user.orbitStatus_${o.status}`)}</strong>
            </div>
          </div>
        </div>
      ),
    },
    { id: "poster", theme: "ink", hold: true, body: <PosterPanel name={name} year={year} /> },
    {
      id: "outro",
      theme: "sun",
      hold: true,
      body: (
        <div className="o-stack center">
          <div className="o-planet">
            <Mark />
          </div>
          <h2 className="o-huge">{t("user.orbitOutro")}</h2>
        </div>
      ),
    }
  );
  return list;
}

function Story({ name, year, o, x }: { name: string; year: number; o: Orbit; x: OrbitExtras }) {
  const navigate = useNavigate();
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [held, setHeld] = useState(false);
  const [sharing, setSharing] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);
  const press = useRef<{ at: number; timer: number } | null>(null);
  const ids = useMemo(() => slidesFor(name, year, o, x, "").map((s) => s.id), [name, year, o, x]);
  const slides = slidesFor(name, year, o, x, ids[index] ?? "");
  const slide = slides[Math.min(index, slides.length - 1)]!;
  const last = slides.length - 1;
  const stopped = paused || held || !!slide.hold;

  const go = useCallback((i: number) => setIndex(Math.max(0, Math.min(last, i))), [last]);

  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    if (bar.dataset.slide !== String(index)) bar.dataset.elapsed = "0";
    bar.dataset.slide = String(index);
    let elapsed = Number(bar.dataset.elapsed);
    bar.style.setProperty("--p", slide.hold ? "1" : String(elapsed / DURATION));
    if (stopped) return;
    let raf = 0;
    let from = performance.now() - elapsed;
    const tick = (now: number) => {
      if (document.hidden) from = now - elapsed;
      elapsed = now - from;
      bar.dataset.elapsed = String(elapsed);
      bar.style.setProperty("--p", String(Math.min(1, elapsed / DURATION)));
      if (elapsed >= DURATION) go(index + 1);
      else raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [index, stopped, slide.hold, go]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, select")) return;
      if (e.key === "ArrowRight") go(index + 1);
      else if (e.key === "ArrowLeft") go(index - 1);
      else if (e.key === " ") setPaused((p) => !p);
      else if (e.key === "Escape") navigate(userUrl(name));
      else return;
      e.preventDefault();
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [index, go, navigate, name]);

  const down = (e: PointerEvent) => {
    if ((e.target as HTMLElement).closest("a, button, [role=radiogroup]")) return;
    press.current = { at: performance.now(), timer: window.setTimeout(() => setHeld(true), HOLD_MS) };
  };
  const up = (e: PointerEvent) => {
    const p = press.current;
    press.current = null;
    if (!p) return;
    clearTimeout(p.timer);
    setHeld(false);
    if (performance.now() - p.at >= HOLD_MS) return;
    const box = e.currentTarget.getBoundingClientRect();
    go(e.clientX - box.left < box.width * 0.3 ? index - 1 : index + 1);
  };
  const cancel = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
    setHeld(false);
  };

  const share = async () => {
    if (!slide.card || sharing) return;
    setSharing(true);
    setPaused(true);
    try {
      const res = await fetch(`/api/user/story-card${qs({ name, year, card: slide.card, ...clock() })}`);
      if (!res.ok) throw new Error(String(res.status));
      const file = new File([await res.blob()], `sonosphere-${year}-${name}-${slide.card}.png`, { type: "image/png" });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: t("user.orbitTitle", { year }) }).catch(() => {});
      } else {
        const url = URL.createObjectURL(file);
        const a = document.createElement("a");
        a.href = url;
        a.download = file.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch {
      // the card stays put, only the share failed
    } finally {
      setSharing(false);
    }
  };

  return (
    <div className="o-stage">
      <section className={`o-frame t-${slide.theme}`} aria-label={t("user.orbitTitle", { year })}>
        <div className="o-progress" ref={barRef}>
          {slides.map((s, i) => (
            <span key={s.id} className={i < index ? "done" : i === index ? "now" : ""}>
              <i />
            </span>
          ))}
        </div>
        <header className="o-top">
          <span className="o-brand">
            <Mark /> sonosphere
          </span>
          <span className="o-tools">
            {!slide.hold && (
              <button
                type="button"
                onClick={() => setPaused((p) => !p)}
                aria-label={paused ? t("user.orbitPlay") : t("user.orbitPause")}
              >
                {paused ? <PlayIcon /> : <PauseIcon />}
              </button>
            )}
            <Link to={userUrl(name)} aria-label={t("user.orbitClose")}>
              <CloseIcon />
            </Link>
          </span>
        </header>
        <div
          className="o-slides"
          onPointerDown={down}
          onPointerUp={up}
          onPointerCancel={cancel}
          onPointerLeave={cancel}
        >
          {slides.map((s, i) => (
            <div
              key={s.id}
              className={`o-slide t-${s.theme}${i === index ? " on" : ""}`}
              aria-hidden={i !== index}
              inert={i !== index}
              role="group"
              aria-label={t("user.orbitProgress", { n: i + 1, total: slides.length })}
            >
              {Math.abs(i - index) <= 1 && s.body}
            </div>
          ))}
        </div>
        <footer className="o-bottom">
          <button
            type="button"
            className="o-nav"
            onClick={() => go(index - 1)}
            disabled={index === 0}
            aria-label={t("user.orbitPrevious")}
          >
            <LeftIcon />
          </button>
          {slide.card ? (
            <button type="button" className="o-btn primary" onClick={share} disabled={sharing}>
              {t("user.orbitShareCard")}
            </button>
          ) : slide.id === "outro" ? (
            <span className="o-row">
              <button type="button" className="o-btn primary" onClick={() => go(0)}>
                {t("user.orbitReplay")}
              </button>
              <Link className="o-btn" to={userUrl(name)}>
                {t("user.orbitProfile")}
              </Link>
            </span>
          ) : (
            <span />
          )}
          <button
            type="button"
            className="o-nav"
            onClick={() => go(index + 1)}
            disabled={index === last}
            aria-label={t("user.orbitNext")}
          >
            <RightIcon />
          </button>
        </footer>
      </section>
    </div>
  );
}
