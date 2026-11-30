import { findArtists, releaseDates, singleTitlesByArtist, type Artist } from "../catalog/repo";
import { requireArtist } from "../catalog/service";
import type { Viewer } from "../http";
import { coarse, FOREVER, range } from "../listening/period";
import * as listening from "../listening/repo";
import { topTagNamesByItem } from "../tags/repo";
import type { User } from "../users/repo";
import { canSee, canSeeCharts, requireVisibleUser } from "../users/service";
import { CHART_PERIODS, parseReleaseFilter, type ChartReply, type ChartRequest } from "../../shared/charts";

export type ChartItem = {
  id: number;
  artist: string;
  album: string | null;
  image: string | null;
  plays: number;
  censored: boolean;
  nsfw: boolean;
};

export type Gathered = { status: "Ok"; items: ChartItem[] } | Exclude<ChartReply, { status: "Ok" }>;

const PAGE = 200;
// how far down the top list a chart looks: further when filters may reject most of it
const SCAN = 1000;
const SCAN_FILTERED = 10_000;
const PREFETCH = 5;
const TOP_TAGS = 8;
const CACHE_TTL = 30_000;
const CACHE_LIMIT = 1024;

const norm = (value: string | null | undefined) => (value ?? "").trim().toLowerCase();
const normGenre = (value: string) => norm(value).replace(/[\s-]/g, "");

function shared<K, T>() {
  const entries = new Map<K, { value: T; expires: number }>();
  return {
    find(key: K): T | undefined {
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (entry.expires <= Date.now()) {
        entries.delete(key);
        return undefined;
      }
      return entry.value;
    },
    save(key: K, value: T) {
      entries.delete(key);
      entries.set(key, { value, expires: Date.now() + CACHE_TTL });
      if (entries.size > CACHE_LIMIT) entries.delete(entries.keys().next().value!);
    },
  };
}

const artistsByName = shared<string, Artist | null>();
const tagsByArtist = shared<number, string[]>();
const singlesByArtist = shared<number, Set<string>>();

async function artistsFor(names: string[]): Promise<Map<string, Artist | null>> {
  const found = new Map<string, Artist | null>();
  const missing: string[] = [];
  for (const name of new Set(names.map(norm))) {
    const hit = artistsByName.find(name);
    if (hit !== undefined) found.set(name, hit);
    else missing.push(name);
  }
  if (missing.length) {
    const rows = await findArtists(missing);
    for (const name of missing) {
      const artist = rows.get(name) ?? null;
      artistsByName.save(name, artist);
      found.set(name, artist);
    }
  }
  return found;
}

async function tagsFor(ids: number[]): Promise<Map<number, string[]>> {
  const found = new Map<number, string[]>();
  const missing: number[] = [];
  for (const id of new Set(ids)) {
    const hit = tagsByArtist.find(id);
    if (hit !== undefined) found.set(id, hit);
    else missing.push(id);
  }
  if (missing.length) {
    const rows = await topTagNamesByItem("artist", missing, TOP_TAGS);
    for (const id of missing) {
      const tags = (rows.get(id) ?? []).map(normGenre);
      tagsByArtist.save(id, tags);
      found.set(id, tags);
    }
  }
  return found;
}

async function singlesFor(ids: number[]): Promise<Map<number, Set<string>>> {
  const found = new Map<number, Set<string>>();
  const missing: number[] = [];
  for (const id of new Set(ids)) {
    const hit = singlesByArtist.find(id);
    if (hit !== undefined) found.set(id, hit);
    else missing.push(id);
  }
  if (missing.length) {
    const rows = await singleTitlesByArtist(missing);
    for (const id of missing) {
      const titles = new Set((rows.get(id) ?? []).map(norm));
      singlesByArtist.save(id, titles);
      found.set(id, titles);
    }
  }
  return found;
}

function censorList(text: string, album: boolean): Map<string, boolean> {
  const entries = text
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  return new Map(
    entries.map((entry) => {
      const nsfw = /^nsfw\s*:/i.test(entry);
      const value = entry.replace(/^nsfw\s*:\s*/i, "");
      const key = album
        ? value
            .split(/\s+[—–-]\s+/, 2)
            .map(norm)
            .join("\u0000")
        : norm(value);
      return [key, nsfw];
    })
  );
}

// The release and artist filters always look across all time.
function chartRange(req: ChartRequest, user: User, viewer: Viewer, allTime: boolean): [number, number] {
  if (allTime) return [0, FOREVER];
  if (req.from === null && req.to === null) return range(new URLSearchParams({ period: CHART_PERIODS[req.period] }));
  const picked: [number, number] = [req.from ?? 0, req.to ?? FOREVER];
  return canSee(user, viewer) ? picked : coarse(picked);
}

export async function gather(req: ChartRequest, viewer: Viewer): Promise<Gathered> {
  const user = await requireVisibleUser(req.username, viewer);
  const albums = req.kind === "albums";
  const needed = req.width * req.height;
  const skipWithoutImage = req.skip || req.rainbow;

  let extra = 0;
  if (skipWithoutImage) extra = req.height * 2 + (req.height > 5 ? 8 : 2);
  if (req.sfw) extra += req.height;
  if (!canSeeCharts(user, viewer)) return { status: "Hidden", amount: 0, extra };

  const { year, decade } = albums ? parseReleaseFilter(req.releaseFilter) : { year: null, decade: null };
  const artistFilter = albums ? req.artist.trim() : "";
  const singles = albums && req.hideSingles;
  const genres = req.genres.map(normGenre).filter(Boolean);
  const filtered = !!(genres.length || year || decade || singles);
  const [from, to] = chartRange(req, user, viewer, !!(year || decade || artistFilter));
  const scope: listening.Scope = { userId: user.id, from, to, viewerId: viewer.id };
  if (artistFilter) scope.artistId = (await requireArtist(artistFilter)).id;
  const scanLimit = filtered ? SCAN_FILTERED : SCAN;

  const loadPage = async (offset: number): Promise<ChartItem[]> => {
    if (albums) {
      const rows = await listening.topAlbumsWithoutTotal(scope, PAGE, offset);
      return rows.map((row) => ({
        id: row.id,
        artist: row.artist,
        album: row.title,
        image: row.image,
        plays: row.playcount,
        censored: false,
        nsfw: false,
      }));
    }
    const rows = await listening.topArtistsWithoutTotal(scope, PAGE, offset);
    return rows.map((row) => ({
      id: row.id,
      artist: row.name,
      album: null,
      image: row.image,
      plays: row.playcount,
      censored: false,
      nsfw: false,
    }));
  };

  const artistIdOf = (item: ChartItem, found: Map<string, Artist | null> | null) => {
    if (!albums) return item.id;
    return found?.get(norm(item.artist))?.id;
  };

  const byGenre = async (pages: ChartItem[][]): Promise<ChartItem[][]> => {
    if (!genres.length) return pages;
    const all = pages.flat();
    const found = albums ? await artistsFor(all.map((item) => item.artist)) : null;
    const ids = all.map((item) => artistIdOf(item, found)).filter((id): id is number => id !== undefined);
    const tags = await tagsFor(ids);
    return pages.map((page) =>
      page.filter((item) => {
        const id = artistIdOf(item, found);
        return id !== undefined && (tags.get(id) ?? []).some((tag) => genres.some((genre) => tag.includes(genre)));
      })
    );
  };

  const byRelease = async (pages: ChartItem[][]): Promise<ChartItem[][]> => {
    if (!year && !decade) return pages;
    const dates = await releaseDates(pages.flat().map((item) => item.id));
    return pages.map((page) =>
      page.filter((item) => {
        const found = /^(\d{4})/.exec(dates.get(item.id) ?? "");
        if (!found) return false;
        const when = Number(found[1]);
        return year ? when === year : when >= decade! && when < decade! + 10;
      })
    );
  };

  const bySingles = async (pages: ChartItem[][]): Promise<ChartItem[][]> => {
    if (!singles) return pages;
    const all = pages.flat();
    const found = await artistsFor(all.map((item) => item.artist));
    const ids = all.map((item) => found.get(norm(item.artist))?.id).filter((id): id is number => id !== undefined);
    const titles = await singlesFor(ids);
    return pages.map((page) =>
      page.filter((item) => {
        const id = found.get(norm(item.artist))?.id;
        return id === undefined || titles.get(id)?.has(norm(item.album)) !== true;
      })
    );
  };

  // how many survived each filter, to say which one left the chart short
  const left = { all: 0, genres: 0, released: 0 };
  const rowsIn = (pages: ChartItem[][]) => pages.reduce((total, page) => total + page.length, 0);

  // Pages are fetched in batches and filtered as they come, so a match far down the list still counts.
  const items: ChartItem[] = [];
  const target = needed + extra;
  const batch = filtered ? PREFETCH : Math.ceil(target / PAGE);
  let scanned = 0;
  while (items.length < target && scanned < scanLimit) {
    const count = Math.min(batch, Math.ceil((scanLimit - scanned) / PAGE));
    const offsets = Array.from({ length: count }, (_, index) => scanned + index * PAGE);
    const fetched = await Promise.all(offsets.map(loadPage));
    const short = fetched.findIndex((page) => page.length < PAGE);
    let pages = short === -1 ? fetched : fetched.slice(0, short + 1);
    scanned += rowsIn(pages);
    left.all += rowsIn(pages);
    pages = await byGenre(pages);
    left.genres += rowsIn(pages);
    pages = await byRelease(pages);
    left.released += rowsIn(pages);
    pages = await bySingles(pages);
    items.push(...pages.flat());
    if (short !== -1) break;
  }
  if (items.length < needed) {
    const amount = items.length;
    if (left.all < needed || left.genres < needed) return { status: "NotEnough", amount, extra };
    if (left.released < needed) {
      return { status: decade ? "NotEnoughReleaseDecade" : "NotEnoughReleaseYear", amount, extra };
    }
    return { status: "NotEnoughNonSingles", amount, extra };
  }

  const taken = items.slice(0, target);

  if (albums) {
    const withoutImage = taken.filter((item) => !item.image).slice(0, 3);
    const found = await artistsFor(withoutImage.map((item) => item.artist));
    for (const item of withoutImage) item.image = found.get(norm(item.artist))?.imageId ?? null;
  }

  const censorArtists = censorList(req.censorArtists, false);
  const censorAlbums = censorList(req.censorAlbums, true);
  for (const item of taken) {
    const artist = norm(item.artist);
    const albumKey = `${artist}\u0000${norm(item.album)}`;
    const nsfw = censorArtists.get(artist) ?? (albums ? censorAlbums.get(albumKey) : undefined);
    if (nsfw === undefined) continue;
    item.nsfw = nsfw;
    item.censored = !nsfw;
  }

  return { status: "Ok", items: taken };
}
