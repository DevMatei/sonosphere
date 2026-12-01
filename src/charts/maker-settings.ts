import { CHART_MAX_SIDE, CHART_PERIODS, type ChartPeriod, type ChartTitles } from "../../shared/charts";

export type Form = {
  username: string;
  kind: "albums" | "artists";
  period: ChartPeriod | "custom";
  fromDay: string;
  toDay: string;
  width: string;
  height: string;
  titles: ChartTitles;
  skip: boolean;
  rainbow: boolean;
  sfw: boolean;
  hideSingles: boolean;
  releaseFilter: string;
  filteredArtist: string;
  genres: string;
  censorArtists: string;
  censorAlbums: string;
};

const INITIAL: Form = {
  username: "",
  kind: "albums",
  period: "weekly",
  fromDay: "",
  toDay: "",
  width: "3",
  height: "3",
  titles: "titles",
  skip: false,
  rainbow: false,
  sfw: false,
  hideSingles: false,
  releaseFilter: "",
  filteredArtist: "",
  genres: "",
  censorArtists: "",
  censorAlbums: "",
};

export const presets = [
  { id: "weekly", label: "music.chartPresetWeekly", form: INITIAL },
  {
    id: "monthly",
    label: "music.chartPresetMonthly",
    form: { ...INITIAL, period: "monthly", width: "5", height: "5" },
  },
  {
    id: "artists",
    label: "music.chartPresetArtists",
    form: { ...INITIAL, kind: "artists", period: "yearly", width: "5", height: "5" },
  },
] as const satisfies readonly { id: string; label: string; form: Form }[];

export function validSide(value: string | null): value is string {
  const side = Number(value);
  return Number.isInteger(side) && side >= 1 && side <= CHART_MAX_SIDE;
}

function readDay(value: string | null): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1970-01-02" || value > "2099-12-30") return "";
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(+date) && date.toISOString().startsWith(value) ? value : "";
}

export function readSettings(params: URLSearchParams, username = ""): Form {
  const period = params.get("period");
  const titles = params.get("titles");
  const width = params.get("width");
  const height = params.get("height");
  const fromDay = readDay(params.get("fromDay"));
  const toDay = readDay(params.get("toDay"));
  return {
    username: (params.get("username") ?? username).slice(0, 64),
    kind: params.get("kind") === "artists" ? "artists" : INITIAL.kind,
    period:
      period === "custom" || (period && Object.hasOwn(CHART_PERIODS, period))
        ? (period as Form["period"])
        : INITIAL.period,
    fromDay,
    toDay: !fromDay || toDay >= fromDay ? toDay : "",
    width: validSide(width) ? width : INITIAL.width,
    height: validSide(height) ? height : INITIAL.height,
    titles: titles === "plays" || titles === "none" ? titles : INITIAL.titles,
    skip: params.get("skip") === "1",
    rainbow: params.get("rainbow") === "1",
    sfw: params.get("sfw") === "1",
    hideSingles: params.get("hideSingles") === "1",
    releaseFilter: (params.get("releaseFilter") ?? "").slice(0, 16),
    filteredArtist: (params.get("filteredArtist") ?? "").slice(0, 200),
    genres: (params.get("genres") ?? "").slice(0, 1000),
    censorArtists: (params.get("censorArtists") ?? "").slice(0, 2000),
    censorAlbums: (params.get("censorAlbums") ?? "").slice(0, 2000),
  };
}

export function writeSettings(params: URLSearchParams, form: Form): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const key of Object.keys(INITIAL) as (keyof Form)[]) {
    const value = form[key];
    if (key !== "username" && value === INITIAL[key]) next.delete(key);
    else next.set(key, value === true ? "1" : String(value));
  }
  return next;
}
