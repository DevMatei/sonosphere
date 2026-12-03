import orbitCss from "./orbit.css" with { type: "text" };
import { type CSSProperties, useEffect, useMemo, useRef } from "react";
import { Link, useParams } from "react-router-dom";
import type { ListeningStats, Report } from "../../../shared/listening";
import { albumUrl, artistUrl, tagUrl, trackUrl, userUrl } from "../../../shared/paths";
import { locale, t, tx } from "../../i18n";
import { clock, num, qs, useApi } from "../../lib";
import { ErrorBox } from "../../ui/base";
import { Lockup, Mark } from "../../ui/brand";
import { NotFound } from "../notfound";
import { PosterPanel } from "./poster";
import { createScene, DEFAULTS, type Keyframe, type SceneState } from "./scene";

type Scene =
  | "hero"
  | "listens"
  | "topArtist"
  | "artists"
  | "tracks"
  | "albums"
  | "months"
  | "clock"
  | "genres"
  | "poster"
  | "outro";

// x and y are fractions of the half screen (-1..1 is edge to edge), z is depth.
const DESKTOP: Record<Scene, Keyframe> = {
  hero: { x: 0.5, y: -0.04, z: 0, scale: 0.74, flat: 1, field: 1, glow: 0.5, spin: 0.15 },
  listens: { x: 0.46, y: -0.03, z: -1.2, scale: 1.3, tilt: 1.25, roll: 0.3, warp: 1, glow: 0.9, spin: 0.6 },
  topArtist: { x: 0.42, y: 0, z: 0, scale: 1.1, tilt: 1.32, roll: 0.22, photo: 1, glow: 1.1, spin: 0.3 },
  artists: { x: -0.5, y: -0.03, z: -1.6, scale: 0.7, tilt: 1.15, roll: 0.4, moons: 1, glow: 0.8, spin: 0.2 },
  tracks: { x: 0.5, y: 0, z: 0, scale: 1.2, tilt: 0.55, roll: -0.15, grooves: 1, spin: 2.2, glow: 0.6 },
  albums: { x: 0.5, y: -1.9, z: -3, scale: 1, tilt: 1.2, glow: 0.4, spin: 0.2 },
  months: { x: 0, y: -0.24, z: -1.5, scale: 0.62, tilt: 0.98, roll: 0, bars: 1, glow: 0.6, spin: 0.1 },
  clock: { x: -0.52, y: 0, z: -1, scale: 1.3, ring: 0, sun: 1, glow: 1.3, spin: 0.25 },
  genres: { x: 0.98, y: -0.15, z: -2, scale: 2, tilt: 1.3, roll: 0.5, ringR: 1.3, glow: 1, spin: 0.35, warp: 0.15 },
  poster: { x: -0.55, y: 0.35, z: -28, scale: 1.6, tilt: 1.2, glow: 0.8, spin: 0.2 },
  outro: { x: 0, y: 0.36, z: 0, scale: 0.34, flat: 1, field: 1, glow: 0.5, spin: 0.15 },
};

// Phones: the planet keeps to the top of the screen and the story sits below it.
const PHONE: Record<Scene, Keyframe> = {
  hero: { x: 0, y: 0.4, z: 0, scale: 0.52, flat: 1, field: 1, glow: 0.5, spin: 0.15 },
  listens: { x: 0, y: 0.42, z: -1.2, scale: 0.78, tilt: 1.25, roll: 0.3, warp: 1, glow: 0.9, spin: 0.6 },
  topArtist: { x: 0, y: 0.38, z: 0, scale: 0.62, tilt: 1.32, roll: 0.22, photo: 1, glow: 1.1, spin: 0.3 },
  artists: { x: 0, y: 0.58, z: -1.6, scale: 0.36, tilt: 1.15, roll: 0.4, moons: 1, glow: 0.8, spin: 0.2 },
  tracks: { x: 0, y: 0.46, z: 0, scale: 0.56, tilt: 0.55, roll: -0.15, grooves: 1, spin: 2.2, glow: 0.6 },
  albums: { x: 0, y: -1.9, z: -3, scale: 1, tilt: 1.2, glow: 0.4, spin: 0.2 },
  months: { x: 0, y: -0.12, z: -1.5, scale: 0.4, tilt: 0.98, roll: 0, bars: 1, glow: 0.6, spin: 0.1 },
  clock: { x: 0, y: 0.42, z: -1, scale: 0.72, ring: 0, sun: 1, glow: 1.3, spin: 0.25 },
  genres: { x: 0.8, y: 0.62, z: -2, scale: 1.2, tilt: 1.3, roll: 0.5, ringR: 1.3, glow: 1, spin: 0.35, warp: 0.15 },
  poster: { x: 0, y: 1.2, z: -28, scale: 1.6, tilt: 1.2, glow: 0.8, spin: 0.2 },
  outro: { x: 0, y: 0.4, z: 0, scale: 0.3, flat: 1, field: 1, glow: 0.5, spin: 0.15 },
};

const PHONE_QUERY = "(max-width: 760px), (max-aspect-ratio: 4/5)";
const smooth = (a: number, b: number, v: number) => {
  const x = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return x * x * (3 - 2 * x);
};
const easeInOut = (v: number) => (v < 0.5 ? 4 * v * v * v : 1 - (-2 * v + 2) ** 3 / 2);
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

const hourName = (hour: number) => new Date(2000, 0, 1, hour).toLocaleTimeString(locale(), { hour: "numeric" });
const monthName = (year: number, month: number, style: "short" | "long") =>
  new Date(Date.UTC(year, month, 1)).toLocaleDateString(locale(), { month: style, timeZone: "UTC" });
// 1 January 2023 was a Sunday, so day n of that week matches getUTCDay().
const weekdayName = (day: number) =>
  new Date(Date.UTC(2023, 0, 1 + day)).toLocaleDateString(locale(), { weekday: "long", timeZone: "UTC" });

export function FullOrbit() {
  const { name = "", year: yearParam } = useParams();
  const now = new Date().getFullYear();
  const year = yearParam ? Number(yearParam) : now;
  const offset = now - year;
  const valid = Number.isInteger(year) && offset >= 0 && offset <= 50;
  const zone = clock();
  const report = useApi<Report>(valid ? `/user/report${qs({ name, type: "year", offset, ...zone })}` : null);
  const stats = useApi<ListeningStats>(valid ? `/user/stats${qs({ name, offset, ...zone })}` : null);

  useEffect(() => {
    document.documentElement.classList.add("orbit-on");
    return () => document.documentElement.classList.remove("orbit-on");
  }, []);

  if (!valid) return <NotFound />;
  const error = report.error ?? stats.error;
  return (
    <div className="orbit">
      <style href="orbit" precedence="route">
        {orbitCss}
      </style>
      {error ? (
        <div className="o-empty">
          <ErrorBox error={error} />
        </div>
      ) : report.data && stats.data ? (
        <Orbit key={`${name}/${year}`} name={name} year={year} r={report.data} s={stats.data} />
      ) : null}
    </div>
  );
}

function Split({ text, className = "" }: { text: string; className?: string }) {
  let i = 0;
  const words = text.split(" ");
  return (
    <span className={`o-split ${className}`} aria-label={text}>
      {words.map((word, w) => (
        <span key={w}>
          {w > 0 && <span className="sp"> </span>}
          <span className="word" aria-hidden="true">
            {[...word].map((ch) => (
              <span key={i} className="ch" style={{ "--ci": i++ } as CSSProperties}>
                {ch}
              </span>
            ))}
          </span>
        </span>
      ))}
    </span>
  );
}

const Count = ({ value }: { value: number }) => <span data-count={value}>0</span>;
const style = (vars: Record<string, string | number>) => vars as CSSProperties;

function Orbit({ name, year, r, s }: { name: string; year: number; r: Report; s: ListeningStats }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const labelsRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLDivElement>(null);
  const sunRef = useRef<HTMLDivElement>(null);
  const flatRef = useRef<HTMLSpanElement>(null);
  const dotsRef = useRef<HTMLElement>(null);
  const nav = useRef<{ go: (i: number) => void }>({ go: () => {} });

  const d = useMemo(() => {
    const plays = r.totals.playcount;
    const top = r.topArtists[0];
    const months = r.buckets.map((b, i) => ({
      label: monthName(year, i, "short"),
      long: monthName(year, i, "long"),
      count: b.count,
    }));
    const peakMonth = months.reduce((a, b) => (b.count > a.count ? b : a), months[0] ?? { long: "", count: 0 });
    const hours = Array.from({ length: 24 }, (_, h) => r.clock.find((c) => c.hour === h)?.count ?? 0);
    const peakHour = hours.indexOf(Math.max(...hours));
    const weekdays = Array.from({ length: 7 }, () => 0);
    for (const day of s.days) weekdays[new Date(`${day.date}T00:00:00Z`).getUTCDay()]! += day.count;
    const tags = [...r.tags].sort((a, b) => b.weight - a.weight).slice(0, 8);
    return {
      plays,
      top,
      hours,
      peakHour,
      months,
      peakMonth,
      peakDay: weekdays.indexOf(Math.max(...weekdays)),
      tags,
      maxArtist: Math.max(1, ...r.topArtists.map((a) => a.playcount)),
      maxTrack: Math.max(1, ...r.topTracks.map((a) => a.playcount)),
      maxHour: Math.max(1, ...hours),
      maxTag: Math.max(1e-9, ...tags.map((g) => g.weight)),
    };
  }, [r, s, year]);

  const scenes: { id: Scene; title: string }[] = [
    { id: "hero", title: t("user.orbitNavStart") },
    { id: "listens", title: t("user.orbitPlays") },
    { id: "topArtist", title: t("user.orbitNavTopArtist") },
    { id: "artists", title: t("user.orbitTopArtists") },
    { id: "tracks", title: t("user.orbitTopTrack") },
    ...(r.topAlbums.length ? [{ id: "albums" as const, title: t("user.orbitTopAlbums") }] : []),
    { id: "months", title: t("user.orbitBiggestMonth") },
    { id: "clock", title: t("user.orbitPeakHour") },
    ...(d.tags.length ? [{ id: "genres" as const, title: t("user.orbitTopTags") }] : []),
    { id: "poster", title: t("user.orbitPoster") },
    { id: "outro", title: t("user.orbitNavEnd") },
  ];

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const coarse = matchMedia("(pointer: coarse)").matches;
    const phone = matchMedia(PHONE_QUERY);
    const sections = [...root.querySelectorAll<HTMLElement>("[data-scene]")];
    const ids = sections.map((el) => el.dataset.scene as Scene);
    const frames = () => {
      const set = phone.matches ? PHONE : DESKTOP;
      return ids.map((id) => ({ ...DEFAULTS, ...set[id] }));
    };
    let keyframes = frames();

    let flatAt = { x: 0, y: 0, r: 0 };
    const scene = (() => {
      try {
        return createScene(canvasRef.current!, labelsRef.current!, { reduced });
      } catch {
        // No WebGL: a flat logo still drifts between sections.
        const img = flatRef.current!;
        canvasRef.current!.hidden = true;
        img.hidden = false;
        let hook: ((v: SceneState) => void) | null = null;
        let raf = 0;
        const state = { ...DEFAULTS, flat: 1, field: 1 };
        const loop = () => {
          hook?.(state);
          raf = requestAnimationFrame(loop);
        };
        raf = requestAnimationFrame(loop);
        return {
          setTarget(v: Keyframe) {
            Object.assign(state, v);
            const depth = 1 / (1 - state.z / 8);
            img.style.transform = `translate(-50%, -50%) translate(${state.x * 50}vw, ${-state.y * 50}vh) scale(${state.scale * depth})`;
            flatAt = {
              x: innerWidth * (0.5 + state.x / 2),
              y: innerHeight * (0.5 - state.y / 2),
              r: innerHeight * 0.17 * state.scale * depth,
            };
          },
          onFrame(fn: (v: SceneState) => void) {
            hook = fn;
          },
          planetScreen: () => flatAt,
          setMoons() {},
          setMonths() {},
          setPhoto: async () => false,
          dispose: () => cancelAnimationFrame(raf),
        };
      }
    })();

    scene.setMoons(r.topArtists.slice(1, 10).map((a) => ({ name: a.name, count: a.playcount })));
    scene.setMonths(d.months);
    if (d.top?.image) void scene.setPhoto(d.top.image);

    let anchors: number[] = [];
    const measure = () => {
      anchors = sections.map((el) => el.offsetTop + el.offsetHeight / 2 - innerHeight / 2);
      anchors[0] = 0;
      if (phone.matches) anchors = sections.map((el) => el.offsetTop);
    };
    const maxScroll = () => document.documentElement.scrollHeight - innerHeight;
    const stops = () => anchors.map((a) => Math.round(Math.min(maxScroll(), Math.max(0, a))));
    const dots = [...(dotsRef.current?.children ?? [])];

    const onScroll = () => {
      const y = scrollY;
      let i = 0;
      while (i < anchors.length - 1 && y >= anchors[i + 1]!) i++;
      const a = keyframes[i]!;
      let p = 0;
      if (i < anchors.length - 1) {
        const b = keyframes[i + 1]!;
        p = (y - anchors[i]!) / (anchors[i + 1]! - anchors[i]!);
        const k = smooth(0.2, 0.8, p);
        const out = { ...a };
        for (const key of Object.keys(a) as (keyof SceneState)[]) out[key] = a[key] + (b[key] - a[key]) * k;
        scene.setTarget(out);
      } else scene.setTarget(a);
      const active = p > 0.5 ? i + 1 : i;
      dots.forEach((el, j) => el.classList.toggle("active", j === active));
    };

    // Checkpoints: a small push carries you to the next section, a small push back returns you.
    const snap = { active: false, raf: 0, timer: 0 as ReturnType<typeof setTimeout> | 0, lastY: scrollY, dir: 0 };
    let target: number | undefined;
    const cancelGlide = () => {
      if (!snap.active) return;
      cancelAnimationFrame(snap.raf);
      snap.active = false;
    };
    const glideTo = (y: number) => {
      cancelGlide();
      const from = scrollY;
      const dist = y - from;
      if (Math.abs(dist) < 2) return;
      if (reduced) {
        scrollTo({ top: y, behavior: "instant" });
        return;
      }
      const dur = Math.min(900, 460 + Math.abs(dist) * 0.25);
      const t0 = performance.now();
      snap.active = true;
      const step = (now: number) => {
        const v = Math.min(1, (now - t0) / dur);
        scrollTo({ top: from + dist * easeInOut(v), behavior: "instant" });
        if (v < 1) snap.raf = requestAnimationFrame(step);
        else {
          snap.active = false;
          target = undefined;
        }
      };
      snap.raf = requestAnimationFrame(step);
    };
    const go = (dir: number) => {
      const pts = stops();
      const y = snap.active && target !== undefined ? target : scrollY;
      const to = dir > 0 ? pts.find((p) => p > y + 3) : [...pts].reverse().find((p) => p < y - 3);
      if (to === undefined) return false;
      glideTo(to);
      target = to;
      return true;
    };
    nav.current.go = (i: number) => {
      const to = stops()[i];
      if (to !== undefined) glideTo(to);
    };
    const settle = () => {
      if (snap.active || coarse) return;
      const y = scrollY;
      const pts = stops();
      if (pts.some((p) => Math.abs(p - y) < 3)) return;
      let i = 0;
      while (i < pts.length - 1 && y >= pts[i + 1]!) i++;
      if (i >= pts.length - 1) return;
      const p = (y - pts[i]!) / (pts[i + 1]! - pts[i]!);
      const forward = snap.dir > 0 ? p > 0.06 : snap.dir < 0 ? p >= 0.94 : p >= 0.5;
      glideTo(pts[forward ? i + 1 : i]!);
    };
    const onScrollSettle = () => {
      if (snap.active) return;
      const y = scrollY;
      if (y !== snap.lastY) snap.dir = Math.sign(y - snap.lastY);
      snap.lastY = y;
      clearTimeout(snap.timer || undefined);
      snap.timer = setTimeout(settle, 120);
    };
    // Trackpad momentum keeps firing after a glide, so a new step needs a pause or a harder flick.
    const wheel = { last: 0, mag: 0, lockUntil: 0 };
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || coarse) return;
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      if (!dy) return;
      e.preventDefault();
      const now = performance.now();
      const mag = Math.abs(dy);
      const fresh = now - wheel.last > 160 || mag > wheel.mag * 1.6 + 4;
      wheel.last = now;
      wheel.mag = mag;
      if (now < wheel.lockUntil || !fresh) return;
      if (go(Math.sign(dy))) wheel.lockUntil = now + 380;
    };
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el?.closest("input, textarea, select, [contenteditable]")) return;
      const next = ({ ArrowDown: 1, PageDown: 1, " ": 1, ArrowUp: -1, PageUp: -1 } as Record<string, number>)[e.key];
      if (!next && e.key !== "Home" && e.key !== "End") return;
      if (e.key === " " && el?.closest("button, a")) return;
      e.preventDefault();
      const pts = stops();
      if (e.key === "Home") glideTo(0);
      else if (e.key === "End") glideTo(pts[pts.length - 1]!);
      else go(next!);
    };
    const onResize = () => {
      keyframes = frames();
      measure();
      onScroll();
    };

    let lastSun = -1;
    let lastClip = "";
    let lastGlow = "";
    let onField: boolean | null = null;
    scene.onFrame((st) => {
      const v = Math.round(st.sun * 100) / 100;
      if (v !== lastSun) {
        root.style.setProperty("--sunmix", String(v));
        lastSun = v;
      }
      const p = scene.planetScreen();
      const f = st.field;
      const diag = Math.hypot(innerWidth, innerHeight);
      const rad = f < 0.004 ? 0 : p.r * 0.98 + (diag - p.r) * f * f * (3 - 2 * f);
      const clip = rad === 0 ? "none" : `circle(${Math.round(rad)}px at ${Math.round(p.x)}px ${Math.round(p.y)}px)`;
      if (clip !== lastClip) {
        fieldRef.current!.style.visibility = rad === 0 ? "hidden" : "visible";
        if (rad) fieldRef.current!.style.clipPath = clip;
        lastClip = clip;
      }
      if (v > 0) {
        const g = `${Math.round((p.x / innerWidth) * 100)}% ${Math.round((p.y / innerHeight) * 100)}%`;
        if (g !== lastGlow) {
          sunRef.current!.style.setProperty("--pos", g);
          lastGlow = g;
        }
      }
      if (f > 0.5 !== onField) {
        onField = f > 0.5;
        root.classList.toggle("on-field", onField);
      }
    });

    const counted = new WeakSet<Element>();
    const countUp = (el: HTMLElement) => {
      if (counted.has(el)) return;
      counted.add(el);
      const end = Number(el.dataset.count) || 0;
      if (reduced) {
        el.textContent = num(end);
        return;
      }
      const start = performance.now();
      const tick = (now: number) => {
        const v = Math.min(1, (now - start) / 1800);
        el.textContent = num(Math.round(end * (1 - (1 - v) ** 4)));
        if (v < 1 && el.isConnected) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    };
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          e.target.classList.add("in");
          for (const el of e.target.querySelectorAll<HTMLElement>("[data-count]")) countUp(el);
        }
      },
      { threshold: 0.3 }
    );
    for (const el of sections) io.observe(el);
    requestAnimationFrame(() => sections[0]?.classList.add("in"));

    measure();
    onScroll();
    addEventListener("scroll", onScroll, { passive: true });
    addEventListener("scroll", onScrollSettle, { passive: true });
    addEventListener("wheel", onWheel, { passive: false });
    addEventListener("keydown", onKey);
    addEventListener("resize", onResize);
    addEventListener("touchstart", cancelGlide, { passive: true });
    addEventListener("pointerdown", cancelGlide, { passive: true });
    phone.addEventListener("change", onResize);
    return () => {
      cancelGlide();
      clearTimeout(snap.timer || undefined);
      io.disconnect();
      scene.dispose();
      removeEventListener("scroll", onScroll);
      removeEventListener("scroll", onScrollSettle);
      removeEventListener("wheel", onWheel);
      removeEventListener("keydown", onKey);
      removeEventListener("resize", onResize);
      removeEventListener("touchstart", cancelGlide);
      removeEventListener("pointerdown", cancelGlide);
      phone.removeEventListener("change", onResize);
    };
  }, [d, r.topArtists]);

  const profile = userUrl(name);
  const top = d.top;
  const topTrack = r.topTracks[0];

  if (!d.plays || !top)
    return (
      <div className="o-empty">
        <p className="o-label">{t("user.orbitTitle", { year })}</p>
        <h1 className="o-display small">{t("user.orbitEmpty", { year })}</h1>
        <div className="o-actions centered">
          <Link className="o-btn primary" to={profile}>
            {t("user.orbitProfile")}
          </Link>
        </div>
      </div>
    );

  return (
    <div ref={rootRef}>
      <div className="o-space" aria-hidden="true">
        <div className="o-sun-glow" ref={sunRef} />
      </div>
      <div className="o-field" ref={fieldRef} aria-hidden="true" />
      <canvas className="o-canvas" ref={canvasRef} aria-hidden="true" />
      <span className="o-flat" ref={flatRef} hidden aria-hidden="true">
        <Mark />
      </span>
      <div className="o-labels" ref={labelsRef} aria-hidden="true" />
      <div className="o-grain" aria-hidden="true" />

      <header className="o-topbar">
        <Link className="o-brand" to="/" aria-label="sonosphere">
          <Lockup />
        </Link>
        <span className="o-topbar-tag">{t("user.orbitTitle", { year })}</span>
        <Link className="o-user" to={profile}>
          <Mark />
          <span>{name}</span>
        </Link>
      </header>

      <nav className="o-dots" ref={dotsRef} aria-label={t("user.orbitSections")}>
        {scenes.map((sc, i) => (
          <button
            key={sc.id}
            type="button"
            data-title={sc.title}
            aria-label={sc.title}
            onClick={() => nav.current.go(i)}
          />
        ))}
      </nav>

      <main className="o-main">
        <section className="o-panel o-ink" data-scene="hero">
          <div className="o-wide-left">
            <p className="o-label o-reveal">@{name}</p>
            <h1 className="o-hero-title">
              <Split className="line" text={t("user.orbitHeroTop")} />
              <Split className="line" text={t("user.orbitHeroBottom")} />
            </h1>
          </div>
          <div className="o-scroll-hint o-reveal" style={style({ "--d": ".9s" })}>
            {t("user.orbitScroll")}
          </div>
        </section>

        <section className="o-panel" data-scene="listens">
          <div className="o-wide-left">
            <p className="o-label o-reveal">{t("user.orbitPlays")}</p>
            <p className="o-mega o-reveal" style={style({ "--d": ".1s" })}>
              <Count value={d.plays} />
            </p>
            <div className="o-stats o-reveal" style={style({ "--d": ".3s" })}>
              <div>
                <b>
                  <Count value={Math.round(r.listeningSeconds / 3600)} />
                </b>
                <span>{t("user.orbitHours")}</span>
              </div>
              <div>
                <b>
                  <Count value={r.totals.artists} />
                </b>
                <span>{t("user.orbitArtists")}</span>
              </div>
              <div>
                <b>
                  <Count value={r.totals.tracks} />
                </b>
                <span>{t("user.orbitTracks")}</span>
              </div>
              <div>
                <b>
                  <Count value={r.totals.albums} />
                </b>
                <span>{t("user.orbitAlbums")}</span>
              </div>
            </div>
          </div>
        </section>

        <section className="o-panel" data-scene="topArtist">
          <div className="o-left">
            <p className="o-label o-reveal">{t("user.orbitNavTopArtist")}</p>
            <h2 className="o-display">
              <Link to={artistUrl(top.name)}>
                <Split text={top.name} />
              </Link>
            </h2>
            <p className="o-meta o-reveal" style={style({ "--d": ".35s" })}>
              {tx("user.orbitArtistMeta", {
                plays: <b>{num(top.playcount)}</b>,
                share: <b>{pct(top.playcount / d.plays)}</b>,
              })}
            </p>
          </div>
        </section>

        <section className="o-panel" data-scene="artists">
          <div className="o-right">
            <p className="o-label o-reveal">{t("user.orbitTopArtists")}</p>
            <ol className="o-board o-reveal" style={style({ "--d": ".1s" })}>
              {r.topArtists.slice(0, 10).map((a, i) => (
                <li
                  key={a.id}
                  className={`${i ? "" : "first"} ${i >= 6 ? "o-hide-phone" : ""}`}
                  style={style({ "--i": i })}
                >
                  <span className="o-rank">{i + 1}</span>
                  <Link className="o-name" to={artistUrl(a.name)}>
                    {a.name}
                  </Link>
                  <span className="o-count">{num(a.playcount)}</span>
                  <span className="o-bar">
                    <i style={style({ "--w": `${(a.playcount / d.maxArtist) * 100}%` })} />
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="o-panel" data-scene="tracks">
          <div className="o-left">
            <p className="o-label o-reveal">{t("user.orbitTopTrack")}</p>
            {topTrack && (
              <>
                <h2 className="o-display">
                  <Link to={trackUrl(topTrack.artist, topTrack.title)}>
                    <Split text={topTrack.title} />
                  </Link>
                </h2>
                <p className="o-meta o-reveal" style={style({ "--d": ".3s" })}>
                  {tx("user.orbitTrackMeta", { artist: topTrack.artist, plays: <b>{num(topTrack.playcount)}</b> })}
                </p>
              </>
            )}
            <ol className="o-board compact o-reveal" style={style({ "--d": ".4s" })}>
              {r.topTracks.slice(0, 5).map((tr, i) => (
                <li key={tr.id} className={i ? "" : "first"} style={style({ "--i": i })}>
                  <span className="o-rank">{i + 1}</span>
                  <Link className="o-name" to={trackUrl(tr.artist, tr.title)}>
                    {tr.title} <span className="o-sub">{tr.artist}</span>
                  </Link>
                  <span className="o-count">{num(tr.playcount)}</span>
                  <span className="o-bar">
                    <i style={style({ "--w": `${(tr.playcount / d.maxTrack) * 100}%` })} />
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {r.topAlbums.length > 0 && (
          <section className="o-panel middle" data-scene="albums">
            <div className="o-full">
              <p className="o-label o-reveal">{t("user.orbitTopAlbums")}</p>
              <div className="o-albums">
                {r.topAlbums.slice(0, 7).map((a, i) => {
                  const caption = (
                    <>
                      <h3>{a.title}</h3>
                      <p>{t("user.orbitAlbumMeta", { artist: a.artist, plays: num(a.playcount) })}</p>
                    </>
                  );
                  return (
                    <Link key={a.id} className="o-album" to={albumUrl(a.artist, a.title)} style={style({ "--i": i })}>
                      <div className="o-cover">
                        <span className="o-fallback">{a.title.trim()[0] ?? "?"}</span>
                        {a.image && <img src={a.image} alt="" loading="lazy" />}
                        <span className="o-album-rank">{i + 1}</span>
                        {i === 0 && <div className="o-cap">{caption}</div>}
                      </div>
                      {i > 0 && caption}
                    </Link>
                  );
                })}
              </div>
            </div>
          </section>
        )}

        <section className="o-panel top" data-scene="months">
          <div className="o-center">
            <p className="o-label o-reveal">{t("user.orbitBiggestMonth")}</p>
            <h2 className="o-display o-reveal" style={style({ "--d": ".1s" })}>
              {d.peakMonth.long}
            </h2>
            <p className="o-meta o-reveal" style={style({ "--d": ".2s" })}>
              {tx("user.orbitPlaysCount", { plays: <b>{num(d.peakMonth.count)}</b> })}
            </p>
          </div>
        </section>

        <section className="o-panel" data-scene="clock">
          <div className="o-right">
            <p className="o-label o-reveal">{t("user.orbitPeakHour")}</p>
            <h2 className="o-display o-reveal" style={style({ "--d": ".1s" })}>
              {hourName(d.peakHour)}
            </h2>
            <p className="o-meta o-reveal" style={style({ "--d": ".2s" })}>
              {tx("user.orbitClockMeta", {
                day: <b>{weekdayName(d.peakDay)}</b>,
                streak: <b>{num(s.longestStreak.days)}</b>,
              })}
            </p>
            <div className="o-reveal" style={style({ "--d": ".3s" })}>
              <div className="o-hours" role="img" aria-label={t("user.orbitHoursChart")}>
                {d.hours.map((count, h) => (
                  <i
                    key={h}
                    className={h === d.peakHour ? "peak" : ""}
                    style={style({ "--v": `${(count / d.maxHour) * 100}%`, "--i": h })}
                  />
                ))}
              </div>
              <div className="o-hour-axis" aria-hidden="true">
                {[0, 6, 12, 18].map((h) => (
                  <span key={h}>{hourName(h)}</span>
                ))}
              </div>
            </div>
          </div>
        </section>

        {d.tags.length > 0 && (
          <section className="o-panel" data-scene="genres">
            <div className="o-tags-col">
              <p className="o-label o-reveal">{t("user.orbitTopTags")}</p>
              <div className="o-tag-cloud">
                {d.tags.map((g, i) => {
                  const v = g.weight / d.maxTag;
                  return (
                    <Link
                      key={g.name}
                      className="o-tag"
                      to={tagUrl(g.name)}
                      style={style({
                        "--i": i,
                        "--fs": `${(2.8 + 11.5 * v ** 1.1).toFixed(2)}vh`,
                        "--a": (0.55 + 0.45 * Math.sqrt(v)).toFixed(2),
                      })}
                    >
                      {g.name}
                    </Link>
                  );
                })}
              </div>
            </div>
          </section>
        )}

        <section className="o-panel poster" data-scene="poster">
          <PosterPanel name={name} year={year} />
        </section>

        <section className="o-panel outro o-ink" data-scene="outro">
          <div className="o-center">
            <h2 className="o-hero-title small">
              <Split className="line" text={t("user.orbitOutroTop")} />
              <Split className="line" text={t("user.orbitOutroBottom")} />
            </h2>
            <div className="o-actions centered o-reveal" style={style({ "--d": ".4s" })}>
              <Link className="o-btn ink" to={profile}>
                {t("user.orbitProfile")}
              </Link>
              <button type="button" className="o-btn outline-ink" onClick={() => nav.current.go(0)}>
                {t("user.orbitBackToTop")}
              </button>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
