import { type CSSProperties, useState } from "react";
import type { OrbitStatus } from "../../../shared/orbit";
import { imageUrl } from "../../lib";
import { Mark } from "../../ui/brand";

export const vars = (v: Record<string, string | number>) => v as CSSProperties;

export function Cover({
  image,
  round,
  small,
  label,
}: {
  image: string | null;
  round?: boolean;
  small?: boolean;
  label: string;
}) {
  const [broken, setBroken] = useState(false);
  return (
    <span className={`o-cover${round ? " round" : ""}`}>
      {image && !broken ? (
        <img
          src={imageUrl(image, small ? "small" : "large")}
          alt=""
          onError={() => setBroken(true)}
          draggable={false}
        />
      ) : (
        <b>{[...label][0]?.toUpperCase()}</b>
      )}
    </span>
  );
}

export function Backdrop({ image }: { image: string | null }) {
  const [broken, setBroken] = useState(false);
  if (!image || broken) return null;
  return (
    <div className="o-backdrop" aria-hidden="true">
      <img src={imageUrl(image)} alt="" onError={() => setBroken(true)} />
    </div>
  );
}

// each digit rolls up from zero when the scene opens
export function Odometer({ value }: { value: string }) {
  let col = 0;
  return (
    <span className="o-odo" aria-label={value}>
      {[...value].map((ch, i) =>
        /\d/.test(ch) ? (
          <span key={i} className="o-odo-col" aria-hidden="true">
            <span className="o-odo-strip" style={vars({ "--d": Number(ch), "--c": col++ })}>
              {"0123456789".split("").map((d) => (
                <span key={d}>{d}</span>
              ))}
            </span>
          </span>
        ) : (
          <span key={i} aria-hidden="true">
            {ch}
          </span>
        )
      )}
    </span>
  );
}

export function PlanetRing({ items }: { items: { name: string; image: string | null }[] }) {
  const moons = items.slice(0, 6);
  return (
    <div className="o-ring" aria-hidden="true">
      <div className="o-ring-plane">
        <div className="o-ring-spin">
          {moons.map((m, i) => (
            <div key={m.name} className="o-ring-arm" style={vars({ "--a": `${(360 / moons.length) * i}deg` })}>
              <div className="o-ring-face">
                <div className="o-ring-up">
                  <Cover image={m.image} label={m.name} round small />
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="o-ring-planet">
        <Mark />
      </div>
    </div>
  );
}

export function Vinyl({ image, label }: { image: string | null; label: string }) {
  return (
    <div className="o-vinyl" aria-hidden="true">
      <div className="o-sleeve">
        <Cover image={image} label={label} />
      </div>
      <div className="o-record">
        <div className="o-record-label">
          <Cover image={image} label={label} round />
        </div>
      </div>
    </div>
  );
}

export function Wall({ items }: { items: { name: string; image: string | null }[] }) {
  const rows = [0, 1, 2].map((r) => {
    const shifted = [...items.slice(r * 3), ...items.slice(0, r * 3)];
    return [...shifted, ...shifted];
  });
  return (
    <div className="o-wall" aria-hidden="true">
      {rows.map((row, r) => (
        <div key={r} className={`o-wall-row${r % 2 ? " back" : ""}`}>
          {row.map((m, i) => (
            <Cover key={`${m.name}-${i}`} image={m.image} label={m.name} small />
          ))}
        </div>
      ))}
    </div>
  );
}

export function System({ items }: { items: { name: string; image: string | null }[] }) {
  const [sun, ...moons] = items.slice(0, 5);
  if (!sun) return null;
  return (
    <div className="o-system" aria-hidden="true">
      {moons.map((m, i) => (
        <div
          key={m.name}
          className="o-orbit"
          style={vars({ "--r": i, "--t": `${18 + i * 7}s`, "--a": `${i * 97}deg` })}
        >
          <div className="o-orbit-arm">
            <div className="o-orbit-moon">
              <Cover image={m.image} label={m.name} round small />
              <i>{i + 2}</i>
            </div>
          </div>
        </div>
      ))}
      <div className="o-system-sun">
        <Cover image={sun.image} label={sun.name} round />
        <i>1</i>
      </div>
    </div>
  );
}

const FAN = [0, -1, 1, -2, 2];

export function Fan({ items }: { items: { title: string; image: string | null }[] }) {
  const cards = items.slice(0, 5);
  return (
    <div className="o-fan" aria-hidden="true">
      {cards.map((c, i) => (
        <div key={`${c.title}-${i}`} className="o-fan-card" style={vars({ "--i": i, "--o": FAN[i] ?? 0 })}>
          <Cover image={c.image} label={c.title} />
        </div>
      ))}
    </div>
  );
}

const arc = (r0: number, r1: number, a0: number, a1: number) => {
  const p = (r: number, a: number) => `${(r * Math.cos(a)).toFixed(2)} ${(r * Math.sin(a)).toFixed(2)}`;
  const big = a1 - a0 > Math.PI ? 1 : 0;
  return `M${p(r0, a0)}L${p(r1, a0)}A${r1} ${r1} 0 ${big} 1 ${p(r1, a1)}L${p(r0, a1)}A${r0} ${r0} 0 ${big} 0 ${p(r0, a0)}Z`;
};

export function Wheel({ values, peak, labels }: { values: number[]; peak: number; labels: string[] }) {
  const max = Math.max(1, ...values);
  const step = (Math.PI * 2) / values.length;
  const gap = values.length > 12 ? 0.02 : 0.05;
  const inner = 36;
  return (
    <svg className="o-wheel" viewBox="-100 -100 200 200" aria-hidden="true">
      <circle r={inner - 6} className="o-wheel-core" />
      {values.map((v, i) => {
        const a0 = -Math.PI / 2 + i * step + gap;
        const a1 = -Math.PI / 2 + (i + 1) * step - gap;
        const r1 = inner + 4 + (v / max) * 50;
        return (
          <path key={i} d={arc(inner, r1, a0, a1)} className={i === peak ? "peak" : ""} style={vars({ "--i": i })} />
        );
      })}
      {labels.map((label, i) => {
        if (!label) return null;
        const a = -Math.PI / 2 + (i + 0.5) * step;
        return (
          <text key={i} x={92 * Math.cos(a)} y={92 * Math.sin(a)} className={i === peak ? "peak" : ""}>
            {label}
          </text>
        );
      })}
    </svg>
  );
}

export function Calendar({
  year,
  days,
  streak,
  end,
}: {
  year: number;
  days: { date: string; count: number }[];
  streak: number;
  end: string | null;
}) {
  const counts = new Map(days.map((d) => [d.date, d.count]));
  const max = Math.max(1, ...days.map((d) => d.count));
  const first = Date.UTC(year, 0, 1);
  const total = (Date.UTC(year + 1, 0, 1) - first) / 86400000;
  const lead = new Date(first).getUTCDay();
  const endAt = end ? Date.parse(`${end}T00:00:00Z`) : null;
  const cells = Array.from({ length: total }, (_, i) => {
    const at = first + i * 86400000;
    const date = new Date(at).toISOString().slice(0, 10);
    const inStreak = endAt !== null && at <= endAt && at > endAt - streak * 86400000;
    return { date, level: (counts.get(date) ?? 0) / max, inStreak, i: i + lead };
  });
  return (
    <div className="o-cal" aria-hidden="true">
      {cells.map((c) => (
        <i
          key={c.date}
          className={c.inStreak ? "streak" : c.level ? "on" : ""}
          style={vars({
            "--l": c.level ? 0.3 + 0.7 * Math.sqrt(c.level) : 0,
            gridColumn: Math.floor(c.i / 7) + 1,
            gridRow: (c.i % 7) + 1,
            "--w": Math.floor(c.i / 7),
          })}
        />
      ))}
    </div>
  );
}

export function Target({ pct }: { pct: number }) {
  const dots = Array.from({ length: 70 }, (_, i) => {
    const a = i * 2.39996;
    const r = 30 + ((i * 37) % 60);
    return { x: r * Math.cos(a), y: r * Math.sin(a) };
  });
  const you = 6 + Math.min(1, pct / 50) * 24;
  return (
    <svg className="o-target" viewBox="-100 -100 200 200" aria-hidden="true">
      {[90, 70, 50, 30].map((r) => (
        <circle key={r} r={r} className="o-target-ring" />
      ))}
      {dots.map((d, i) => (
        <circle key={i} cx={d.x} cy={d.y} r={1.6} className="o-target-dot" style={vars({ "--i": i })} />
      ))}
      <circle cx={you * 0.7} cy={-you * 0.7} r={7} className="o-target-you" />
    </svg>
  );
}

export function Binary({ me, them }: { me: string; them: { name: string; image: string | null } }) {
  return (
    <div className="o-binary" aria-hidden="true">
      <div className="o-binary-path" />
      <div className="o-binary-spin">
        <div className="o-binary-body a">
          <span className="o-binary-me" title={me}>
            <Mark />
          </span>
        </div>
        <div className="o-binary-body b">
          <Cover image={them.image} label={them.name} round />
        </div>
      </div>
    </div>
  );
}

export function Emblem({ status }: { status: OrbitStatus }) {
  return (
    <svg className={`o-emblem ${status}`} viewBox="-100 -100 200 200" aria-hidden="true">
      {status === "singleStar" && (
        <>
          <ellipse rx="86" ry="30" className="line" transform="rotate(-20)" />
          <path className="fill spin" d="M0-52 12-16 50-16 19 6 31 44 0 21-31 44-19 6-50-16-12-16Z" />
          <circle cx="78" cy="-30" r="7" className="accent" />
        </>
      )}
      {status === "nightSide" && (
        <>
          <circle r="52" className="fill" />
          <circle r="52" cx="22" cy="-10" className="bg" />
          {[
            [60, -60],
            [-70, -40],
            [70, 50],
            [-50, 70],
            [20, -80],
          ].map(([x, y]) => (
            <circle key={`${x}${y}`} cx={x} cy={y} r="3" className="fill twinkle" />
          ))}
        </>
      )}
      {status === "explorer" && (
        <>
          <path d="M-80 70C-40 70-60 10-10 10S30-50 70-60" className="line dash" />
          <circle cx="-80" cy="70" r="8" className="fill" />
          <circle cx="-10" cy="10" r="12" className="fill" />
          <circle cx="70" cy="-60" r="18" className="accent" />
        </>
      )}
      {status === "onRepeat" && (
        <g className="spin">
          {[30, 40, 50, 60, 70].map((r) => (
            <ellipse key={r} rx={r} ry={r * 0.4} className="line" />
          ))}
          <circle cx="70" r="8" className="accent" />
          <circle r="18" className="fill" />
        </g>
      )}
      {status === "dailyRotation" && (
        <g className="spin">
          {Array.from({ length: 7 }, (_, i) => {
            const a = (i / 7) * Math.PI * 2;
            return (
              <circle key={i} cx={66 * Math.cos(a)} cy={66 * Math.sin(a)} r="13" className={i ? "fill" : "accent"} />
            );
          })}
          <circle r="66" className="line" />
        </g>
      )}
      {status === "wideOrbit" && (
        <>
          {[40, 62, 84].map((r, i) => (
            <ellipse key={r} rx={r * 1.15} ry={r * 0.5} className="line" transform={`rotate(${-15 + i * 12})`} />
          ))}
          <circle r="16" className="fill" />
          <circle cx="-90" cy="10" r="6" className="accent" />
          <circle cx="60" cy="-30" r="5" className="fill" />
          <circle cx="20" cy="40" r="7" className="fill" />
        </>
      )}
    </svg>
  );
}
