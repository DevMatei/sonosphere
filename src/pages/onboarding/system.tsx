import { Suspense, useEffect, useLayoutEffect, useRef, type CSSProperties } from "react";
import { imageUrl, useApi } from "../../lib";
import type { Step } from "./parts";

export type Album = { id: number; title: string; artist: string; image: string | null };
export const ALBUMS_PATH = "/charts?kind=albums&period=overall&limit=12";

const ORBIT_SIZE = { import: 10, scrobble: 3, connect: 7, done: 12 };

function seeded(n: number) {
  let s = n;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

const rand = seeded(42);
const STARS = Array.from({ length: 70 }, () => ({
  left: `${rand() * 100}%`,
  top: `${rand() * 100}%`,
  size: rand() > 0.85 ? 3 : 2,
  opacity: 0.15 + rand() * 0.5,
}));

const v = (vars: Record<string, string | number>) => vars as CSSProperties;

export function Sky() {
  return (
    <div className="ob-stars" aria-hidden="true">
      {STARS.map((s, i) => (
        <i key={i} style={{ left: s.left, top: s.top, width: s.size, height: s.size, opacity: s.opacity }} />
      ))}
    </div>
  );
}

function Planet() {
  return (
    <svg className="ob-planet" viewBox="-6 -6 52 52" aria-hidden="true">
      <defs>
        <clipPath id="ob-back">
          <rect x="-10" y="-10" width="60" height="30.6" />
        </clipPath>
        <clipPath id="ob-front">
          <rect x="-10" y="19.4" width="60" height="30.6" />
        </clipPath>
      </defs>
      <g className="ob-ring-tilt">
        <ellipse className="ob-ring" clipPath="url(#ob-back)" cx="20" cy="20" rx="18.5" ry="7" pathLength="1" />
      </g>
      <circle className="ob-sphere" cx="20" cy="20" r="11" />
      <g className="ob-ring-tilt">
        <ellipse className="ob-ring" clipPath="url(#ob-front)" cx="20" cy="20" rx="18.5" ry="7" pathLength="1" />
      </g>
    </svg>
  );
}

const SLOTS = 12;

function depth(turn: number) {
  const stops = [0.85, 1, 0.85, 0.55, 0.85];
  const at = turn * 4;
  const i = Math.floor(at);
  return stops[i] + (stops[Math.min(i + 1, 4)] - stops[i]) * (at - i);
}

function Satellites({ count }: { count: number }) {
  const { data } = useApi<{ items: Album[] }>(ALBUMS_PATH);
  const covers = (data?.items ?? []).filter((a) => a.image).slice(0, SLOTS);
  const shown = (i: number) => i === 0 || Math.floor((i * count) / SLOTS) > Math.floor(((i - 1) * count) / SLOTS);
  return covers.map((a, i) => (
    <div
      key={a.id}
      className={shown(i) ? "ob-sat" : "ob-sat off"}
      style={v({ "--ob-a": `${(i / SLOTS) * 360}deg`, filter: `brightness(${depth(i / SLOTS)})` })}
    >
      <img src={imageUrl(a.image as string, "small")} alt="" draggable={false} />
    </div>
  ));
}

function place(el: HTMLElement): Keyframe {
  const css = getComputedStyle(el);
  return { left: css.left, top: css.top, transform: css.transform };
}

export function System({ step }: { step: Step }) {
  const box = useRef<HTMLDivElement>(null);
  const last = useRef<Keyframe>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const now = place(el);
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (last.current && !still)
      el.animate([last.current, now], { duration: 1200, easing: "cubic-bezier(0.65, 0, 0.25, 1)" });
    last.current = now;
  }, [step]);
  useEffect(() => {
    const el = box.current;
    if (!el?.parentElement) return;
    const watch = new ResizeObserver(() => {
      if (!el.getAnimations().length) last.current = place(el);
    });
    watch.observe(el.parentElement);
    return () => watch.disconnect();
  }, []);
  return (
    <div className="ob-system" ref={box} aria-hidden="true">
      <div className="ob-orbit">
        <div className="ob-plane">
          {step === "done" && (
            <div className="ob-burst">
              <i />
              <i />
              <i />
            </div>
          )}
          <Planet />
          <Suspense fallback={null}>
            {step !== "hello" && step !== "origin" && <Satellites count={ORBIT_SIZE[step]} />}
          </Suspense>
        </div>
      </div>
    </div>
  );
}
