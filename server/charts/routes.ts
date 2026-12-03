import { join } from "node:path";
import { clockOf, midnight, zoneFrom } from "../time";
import { need } from "../guards";
import { bad, fail, HttpError, ipOf, limit, limitWindows, Router, type Body } from "../http";
import { exclusive, getJson, setJson } from "../kv";
import { requestLocale } from "../i18n";
import { picture } from "../images/routes";
import { format, type Entry, type Locale } from "../../shared/i18n/core";
import {
  CHART_MAX_SIDE,
  CHART_PERIODS,
  type ChartPeriod,
  type ChartReply,
  type ChartRequest,
  type ChartTitles,
} from "../../shared/charts";
import { series, topArtistsWithoutTotal, topTracksWithoutTotal } from "../listening/repo";
import { canSee, requireVisibleUser } from "../users/service";
import { FOREVER } from "../listening/period";
import { inParallel } from "../util";
import { gather, type ChartItem } from "./data";
import type { RenderCell, RenderJob } from "./render";
import type { CardJob } from "./year-card";
import type { StoryJob } from "./story-card";

export const router = new Router();
const YEAR_CARD_TTL = 3 * 60_000;
const pendingCards = new Map<string, Promise<string>>();

export function yearCard(key: string, draw: () => Promise<string>): Promise<string> {
  const pending = pendingCards.get(key);
  if (pending) return pending;
  const value = (async () => {
    const cached = await getJson<string>(key);
    if (cached) return cached;
    const png = await draw();
    await setJson(key, png, YEAR_CARD_TTL);
    return png;
  })().finally(() => pendingCards.delete(key));
  pendingCards.set(key, value);
  return value;
}

const SCRIPT = join(import.meta.dir, "render.ts");
const CARD_SCRIPT = join(import.meta.dir, "year-card.ts");
const FONTS = join(import.meta.dir, "../../node_modules/@fontsource-variable/source-sans-3/files");
const TIME_LIMIT_MS = 45_000;
// a queued request gives up before a running render's own timeout
const WAIT_LIMIT_MS = 15_000;
const RETRY_MIN_MS = 50;
const RETRY_MAX_MS = 1000;
// renewed while the render runs, so this only bounds a crashed render's lock
const SLOT_LEASE_MS = 10_000;
const MAX_RUNNING = 2;
const MAX_WAITING = 8;
const MAX_TEXT = 200;
const MAX_LIST = 2000;
const MAX_GENRES = 10;

const KINDS = ["albums", "artists"] as const;
const TITLES: ChartTitles[] = ["titles", "plays", "none"];

let waiting = 0;
let polling = false;
const queued: (() => void)[] = [];

async function pollTurn(): Promise<void> {
  if (!polling) {
    polling = true;
    return;
  }
  await new Promise<void>((resolve) => queued.push(resolve));
}

function nextPoller(): void {
  const next = queued.shift();
  if (next) next();
  else polling = false;
}

// render slots are shared locks, so every replica together runs at most MAX_RUNNING renders
export async function slot<T>(job: () => Promise<T>): Promise<T> {
  if (waiting >= MAX_WAITING) throw new HttpError(503, "tooManyRequestsTryAgain", 30);
  waiting++;
  let handed = false;
  try {
    await pollTurn();
    const until = Date.now() + WAIT_LIMIT_MS;
    let backoff = RETRY_MIN_MS;
    try {
      while (Date.now() < until) {
        for (let i = 0; i < MAX_RUNNING; i++) {
          const done = await exclusive(`chart-slot:${i}`, SLOT_LEASE_MS, async () => {
            waiting--;
            nextPoller();
            handed = true;
            try {
              return { value: await job() };
            } finally {
              waiting++;
            }
          });
          if (done) return done.value;
        }
        const left = until - Date.now();
        if (left <= 0) break;
        await Bun.sleep(Math.min(left, backoff + Math.random() * backoff));
        backoff = Math.min(backoff * 2, RETRY_MAX_MS);
      }
      throw new HttpError(503, "tooManyRequestsTryAgain", 30);
    } finally {
      if (!handed) nextPoller();
    }
  } finally {
    waiting--;
  }
}

const text = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : "");
const flag = (value: unknown) => value === true;

function side(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > CHART_MAX_SIDE) bad("invalidNumber");
  return value as number;
}

function moment(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > FOREVER) bad("invalidNumber");
  return value as number;
}

function parse(body: Body): ChartRequest {
  const period = String(body.period);
  const from = moment(body.from);
  const to = moment(body.to);
  if (from !== null && to !== null && from >= to) bad("invalidNumber");
  return {
    username: text(body.username, 64).trim(),
    kind: KINDS.find((k) => k === body.kind) ?? "albums",
    period: (period in CHART_PERIODS ? period : "weekly") as ChartPeriod,
    from,
    to,
    width: side(body.width),
    height: side(body.height),
    titles: TITLES.find((t) => t === body.titles) ?? "titles",
    skip: flag(body.skip),
    rainbow: flag(body.rainbow),
    sfw: flag(body.sfw),
    hideSingles: flag(body.hideSingles),
    releaseFilter: text(body.releaseFilter, 16),
    artist: text(body.artist, MAX_TEXT),
    genres: (Array.isArray(body.genres) ? body.genres : [])
      .slice(0, MAX_GENRES)
      .map((genre) => text(genre, 64))
      .filter(Boolean),
    censorArtists: text(body.censorArtists, MAX_LIST),
    censorAlbums: text(body.censorAlbums, MAX_LIST),
  };
}

function cellSize(width: number, height: number): number {
  const longest = Math.max(width, height);
  return Math.min(640, Math.max(200, Math.floor(3200 / longest)));
}

type Music = Record<string, Entry>;
const catalogs = new Map<Locale, Promise<Music>>();
function music(locale: Locale): Promise<Music> {
  const hit =
    catalogs.get(locale) ?? import(`../../shared/i18n/${locale}/music.ts`).then((m: { default: Music }) => m.default);
  catalogs.set(locale, hit);
  return hit;
}

const THUMB_TTL_MS = 5 * 60_000;
const THUMB_LIMIT = 512;
const thumbs = new Map<string, { value: string | null; expires: number }>();

async function thumbnail(id: string, small: boolean): Promise<string | null> {
  const key = `${id}:${small ? "s" : "l"}`;
  const hit = thumbs.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  if (hit) thumbs.delete(key);
  const pic = await picture(id, small).catch(() => null);
  const value = pic ? Buffer.from(pic.data).toString("base64") : null;
  thumbs.delete(key);
  thumbs.set(key, { value, expires: Date.now() + THUMB_TTL_MS });
  if (thumbs.size > THUMB_LIMIT) thumbs.delete(thumbs.keys().next().value!);
  return value;
}

async function cells(items: ChartItem[], req: ChartRequest, size: number, locale: Locale): Promise<RenderCell[]> {
  const words = await music(locale);
  const small = size <= 320;
  const onlyAlbums = req.kind === "albums" && req.artist.trim();
  const loaded: RenderCell[] = [];
  await inParallel(
    6,
    items.map((item, index) => async () => {
      const pic = item.image && !item.censored ? await thumbnail(item.image, small) : null;
      loaded[index] = {
        index,
        top: req.kind === "artists" ? item.artist : onlyAlbums ? item.album : item.artist,
        bottom: req.kind === "albums" && !onlyAlbums ? item.album : null,
        plays: req.titles === "plays" && item.plays ? format(locale, words.chartPlays!, { count: item.plays }) : null,
        image: pic,
        censored: item.censored,
        nsfw: item.nsfw,
      };
    })
  );
  return loaded;
}

// Decoding pictures and drawing runs in its own process, with no environment and a hard time limit.
export async function draw<T>(script: string, job: RenderJob | CardJob | StoryJob, fonts = FONTS): Promise<T> {
  const child = Bun.spawn([process.execPath, script, fonts], {
    stdin: new TextEncoder().encode(JSON.stringify(job)),
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: "/usr/bin:/bin", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", HOME: "/tmp" },
    timeout: TIME_LIMIT_MS,
    killSignal: "SIGKILL",
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0 || !out) {
    console.error("chart render failed:", code, err.trim().slice(0, 300));
    fail(500, "somethingWentWrong");
  }
  return JSON.parse(out);
}

router.post<ChartReply>("/api/charts", async (c) => {
  const user = need(c);
  const req = parse(c.body);
  if (!req.username) bad("userNotFound");
  const locale = requestLocale(c.req);
  await limitWindows(
    { kind: "sliding", key: `chart:${user.id}`, max: 12, seconds: 600, message: "goingABitFast" },
    { kind: "sliding", key: `chart-ip:${ipOf(c.req)}`, max: 30, seconds: 600, message: "tooManyRequestsFromHere" }
  );
  return slot(async (): Promise<ChartReply | Response> => {
    const found = await gather(req, user);
    if (found.status !== "Ok") return found;
    const size = cellSize(req.width, req.height);
    const words = await music(locale);
    const { drawn, jpeg } = await draw<{ drawn: number[]; jpeg: string }>(SCRIPT, {
      width: req.width,
      height: req.height,
      cellSize: size,
      titles: req.titles,
      artistChart: req.kind === "artists",
      rainbow: req.rainbow,
      skipWithoutImage: req.skip || req.rainbow,
      skipNsfw: req.sfw,
      labels: { censored: format(locale, words.chartCensored!), noImage: format(locale, words.chartNoImage!) },
      cells: await cells(found.items, req, size, locale),
    });
    // every item can be skipped for missing artwork or adult content, leaving a black image
    if (!drawn.length) return { status: "NothingDrawn", amount: 0, extra: 0 };
    const chart = {
      status: "Ok",
      width: size * req.width,
      height: size * req.height,
      drawn: drawn.length,
      names: drawn.map((i) => ({ artist: found.items[i]!.artist, album: found.items[i]!.album })),
    } as const;
    if (c.req.headers.get("Accept") === "multipart/form-data") {
      const response = new FormData();
      response.set("chart", JSON.stringify(chart));
      response.set("image", new Blob([Buffer.from(jpeg, "base64")], { type: "image/jpeg" }), "chart.jpg");
      return new Response(response, { headers: { "Cache-Control": "private, no-store", Vary: "Accept" } });
    }
    return {
      ...chart,
      image: jpeg,
    };
  });
});

router.get("/api/user/year-card", async (c) => {
  const u = await requireVisibleUser(c.q.get("name"), c.user);
  if (!canSee(u, c.user)) fail(403, "userKeepsTheirListeningPrivate");
  await limit(`yearcard:${ipOf(c.req)}`, 20, 600, "goingABitFast");
  const year = Number(c.q.get("year"));
  if (!Number.isInteger(year) || year < 2000 || year > new Date().getUTCFullYear()) bad("invalidNumber");
  const z = zoneFrom(c.q);
  const locale = requestLocale(c.req);
  const key = `year-card:${u.id}:${u.username}:${year}:${locale}:${z.name ?? z.minutes}`;
  const png = await yearCard(key, () =>
    slot(async () => {
      const scope = { userId: u.id, from: midnight(z, year, 0, 1), to: midnight(z, year + 1, 0, 1) };
      const [days, artists, tracks, words] = await Promise.all([
        series(scope, "day", await clockOf(z)),
        topArtistsWithoutTotal(scope, 5),
        topTracksWithoutTotal(scope, 5),
        music(locale),
      ]);
      const total = days.reduce((sum, day) => sum + day.c, 0);
      const number = new Intl.NumberFormat(locale);
      const plays = (count: number) => format(locale, words.chartPlays!, { count });
      const base64 = async (id: string | null, small: boolean) => {
        const pic = id ? await picture(id, small).catch(() => null) : null;
        return pic ? Buffer.from(pic.data).toString("base64") : null;
      };
      const job: CardJob = {
        name: u.username,
        title: format(locale, words.yearCardTitle!, { year }),
        plays: number.format(total),
        playsLabel: format(locale, words.yearCardScrobbles!, { count: total }),
        days: number.format(days.length),
        daysLabel: format(locale, words.yearCardDays!, { count: days.length }),
        artistsLabel: format(locale, words.topArtists!),
        tracksLabel: format(locale, words.topTracks!),
        artists: await Promise.all(
          artists.map(async (a, i) => ({
            name: a.name,
            plays: plays(a.playcount),
            image: i ? null : await base64(a.image, false),
          }))
        ),
        tracks: await Promise.all(
          tracks.map(async (t) => ({
            title: t.title,
            artist: t.artist,
            plays: plays(t.playcount),
            image: await base64(t.image, true),
          }))
        ),
      };
      return (await draw<{ png: string }>(CARD_SCRIPT, job)).png;
    })
  );
  return new Response(Buffer.from(png, "base64"), {
    headers: {
      "Content-Type": "image/png",
      "Content-Disposition": `attachment; filename="${u.username}-${year}.png"`,
      "Cache-Control": "private, no-store",
    },
  });
});
