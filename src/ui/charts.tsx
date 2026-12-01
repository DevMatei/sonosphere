import { useMemo, useState } from "react";
import { t, tx } from "../i18n";
import { date, dateMonth, num } from "../lib";
import type { TrendPoint } from "../../shared/catalog";

const col = "flex-1 min-w-0 flex items-end relative outline-offset-0";
const bar = "w-full rounded-t-[2px] min-h-px";
const axisLabel = "flex-1 min-w-0 text-center whitespace-nowrap overflow-visible";
const tooltip =
  "absolute bottom-[calc(100%+4px)] bg-site-ink text-site-bg px-[9px] py-[5px] text-[13px] leading-[1.3] " +
  "whitespace-nowrap z-5 pointer-events-none";
const tooltipPlace = (i: number, count: number) => {
  if (i === count - 1) return "right-0";
  if (i === 0) return "left-0";
  return "left-1/2 -translate-x-1/2";
};

function Bar({
  point,
  max,
  index,
  count,
  unit,
}: {
  point: { label: string; value: number; tip?: string };
  max: number;
  index: number;
  count: number;
  unit: string;
}) {
  const [hover, setHover] = useState(false);
  return (
    <div
      className={`${col} ${hover ? "bg-site-panel" : ""}`}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setHover(true)}
      onBlur={() => setHover(false)}
      tabIndex={0}
      aria-label={t("music.barValue", { label: point.tip || point.label, value: num(point.value), unit })}
    >
      <div
        className={`${bar} ${hover ? "bg-site-accent-dark" : "bg-site-accent"}`}
        style={{ height: `${(point.value / max) * 100}%` }}
      />
      {hover && (
        <div className={`${tooltip} ${tooltipPlace(index, count)}`}>
          {tx("music.barTooltip", { value: <b>{num(point.value)}</b>, unit })}
          <br />
          <span className="text-(--edge) text-[12px]">{point.tip || point.label}</span>
        </div>
      )}
    </div>
  );
}

export function BarChart({
  data,
  height = 160,
  unit = t("music.scrobblesUnit"),
  every = 1,
}: {
  data: { label: string; value: number; tip?: string }[];
  height?: number;
  unit?: string;
  every?: number;
}) {
  const max = useMemo(() => data.reduce((max, point) => Math.max(max, point.value), 1), [data]);
  const labels = useMemo(
    () =>
      data.map((point, i) => (
        <span key={i} className={axisLabel}>
          {i % every === 0 ? point.label : ""}
        </span>
      )),
    [data, every]
  );
  return (
    <figure dir="ltr" className="m-0 mb-2 relative">
      <div className="text-[11px] text-site-muted [border-bottom:1px_dashed_var(--line)] text-right leading-[1.5]">
        {num(max)}
      </div>
      <div className="flex items-stretch gap-0.5 border-b border-b-(--edge)" style={{ height }}>
        {data.map((d, i) => (
          <Bar key={i} point={d} max={max} index={i} count={data.length} unit={unit} />
        ))}
      </div>
      <div className="flex gap-0.5 text-[11px] text-site-muted pt-[3px]">{labels}</div>
    </figure>
  );
}
export const weekTrend = (trend: TrendPoint[]) =>
  trend.map((point) => ({
    label: dateMonth(point.start),
    value: point.count,
    tip: t("music.weekOf", { date: date(point.start) }),
  }));
