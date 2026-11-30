import { ipOf, limitWindows, paging, Router } from "../http";
import { digest, norm } from "../util";
import * as repo from "./repo";
import * as mbdb from "../metadata/mbdb";
import { rankArtists, rankTitles } from "./rank";
import type { SearchResults } from "../../shared/search";
import { wantBare, wantCovers } from "../metadata/wanted";
import { esOn, findAll, type Hit } from "./es";
import { getJson, setJson } from "../kv";

export const router = new Router();

router.get<SearchResults>("/api/search", async (c) => {
  const term = norm(c.q.get("q") || "");
  const type = c.q.get("type") || "all";
  const pg = paging(c.q, type === "all" ? 8 : 32, 50);
  if (!term) return { artists: [], albums: [], tracks: [], tags: [], users: [] };
  const who = c.user ? `u${c.user.id}` : ipOf(c.req);
  await limitWindows(
    { kind: "fixed", key: `search:${who}`, max: 60, seconds: 60, message: "tooManySearchesWaitMoment" },
    { kind: "fixed", key: `search-h:${who}`, max: 1000, seconds: 3600, message: "tooManySearchesTryAgain" }
  );
  const q = { term, limit: pg.limit, offset: pg.offset };
  const termKey = digest(term);
  // Keep account visibility and listening privacy changes effective even on cache hits.
  const [result, users] = await Promise.all([
    cachedSearch(type, q, termKey),
    type === "all" || type === "users" ? repo.searchUsers({ ...q, limit: q.limit + 1 }) : [],
  ]);
  const tracks = await repo.withLoved(result.tracks, c.user?.id);
  return {
    ...result,
    tracks,
    users: users.slice(0, q.limit),
    more: { ...result.more, users: users.length > q.limit },
    ...pg,
  };
});

type Query = { term: string; limit: number; offset: number };
type CatalogResults = Omit<SearchResults, "users" | "more" | "tracks"> & {
  tracks: repo.CatalogTrack[];
  more: Omit<NonNullable<SearchResults["more"]>, "users">;
};
type Candidates = Omit<CatalogResults, "more">;
const pending = new Map<string, Promise<unknown>>();
const SEARCH_TTL = 15_000;

function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const running = pending.get(key);
  if (running) return running as Promise<T>;
  const lookup = (async () => {
    const hit = await getJson<T>(key);
    if (hit) return hit;
    const result = await load();
    await setJson(key, result, SEARCH_TTL);
    return result;
  })().finally(() => pending.delete(key));
  pending.set(key, lookup);
  return lookup;
}

function candidatesKey(termKey: string, type: string) {
  return `search:ranked:v1:${termKey}:${type}`;
}

function batchKey(termKey: string, mode: "scan" | "ids", kinds: readonly Kind[], q: Query) {
  return `search:batch:${mode}:v1:${termKey}:${kinds.join("+")}:${q.limit}:${q.offset}`;
}

function cachedSearch(type: string, q: Query, termKey: string): Promise<CatalogResults> {
  if (!CACHED_TYPES.has(type)) return Promise.resolve(pageCatalog(emptyCandidates(), q));
  return cached(candidatesKey(termKey, type), () => loadCandidates(type, q.term, termKey)).then((all) =>
    pageCatalog(all, q)
  );
}

// Every page shows its own slice of the same ranked blend of ours and MusicBrainz's, so nothing repeats or goes
// missing between pages. The blend is cached per term rather than rebuilt at full depth for every page.
async function loadCandidates(type: string, term: string, termKey: string): Promise<Candidates> {
  const want = (t: string) => type === "all" || type === t;
  const wanted = KINDS.filter(want);
  const found = await lookUp(wanted, { term, limit: MAX_RANKED, offset: 0 });
  const none = (): Promise<never[]> => Promise.resolve([]);
  const theirs = <T, D>(kind: Kind, hit: (d: D) => T, scan: () => Promise<T[]>): Promise<T[]> => {
    const hits = found.get(`mb_${kind}`);
    if (hits) return Promise.resolve(hits.map((h) => hit(h.doc as D)));
    return mbdb.mbdbOn ? inTime(scan) : none();
  };
  const [mine, mbArtists, mbAlbums, mbTracks, tags] = await Promise.all([
    mineRows(wanted, { term, limit: MAX_RANKED, offset: 0 }, found, termKey),
    want("artists")
      ? theirs(
          "artists",
          (d: mbdb.IndexedArtist) => mbdb.artistHit(d, term),
          () => mbdb.searchArtists(term)
        )
      : none(),
    want("albums") ? theirs("albums", mbdb.titleHit, () => mbdb.searchAlbums(term)) : none(),
    want("tracks") ? theirs("tracks", mbdb.titleHit, () => mbdb.searchTracks(term)) : none(),
    want("tags") ? repo.searchTags({ term, limit: MAX_RANKED, offset: 0 }) : none(),
  ]);

  return {
    artists: rankArtists(
      wantBare("artist", mine.artists, (r) => r.id),
      mbArtists,
      term,
      MAX_RANKED
    ),
    albums: rankTitles(
      wantBare("album", mine.albums, (r) => r.id),
      mbAlbums,
      term,
      MAX_RANKED,
      (h) => ({
        id: 0,
        title: h.title,
        artist: h.artist,
        image: null,
        listeners: 0,
      })
    ),
    tracks: rankTitles(
      wantCovers(mine.tracks, (r) => r.id),
      mbTracks,
      term,
      MAX_RANKED,
      (h) => ({
        id: 0,
        title: h.title,
        artist: h.artist,
        album: null,
        image: null,
        duration: h.seconds,
        listeners: 0,
        playcount: 0,
      })
    ),
    tags,
  };
}

function pageCatalog(all: Candidates, q: Query): CatalogResults {
  // one past the page, to tell whether another page exists
  const page = <T>(xs: T[]) => xs.slice(q.offset, q.offset + q.limit + 1);
  const shown = <T>(xs: T[]) => xs.slice(0, q.limit);
  const artists = page(all.artists);
  const albums = page(all.albums);
  const tracks = page(all.tracks);
  const tags = page(all.tags);
  return {
    artists: shown(artists),
    albums: shown(albums),
    tracks: shown(tracks),
    tags: shown(tags),
    more: {
      artists: artists.length > q.limit,
      albums: albums.length > q.limit,
      tracks: tracks.length > q.limit,
      tags: tags.length > q.limit,
    },
  };
}

const emptyCandidates = (): Candidates => ({ artists: [], albums: [], tracks: [], tags: [] });

async function mineRows(
  kinds: readonly Kind[],
  q: Query,
  found: Map<string, Hit<unknown>[]>,
  termKey: string
): Promise<repo.CatalogRows> {
  const scans: Kind[] = [];
  const ids: Partial<Record<Kind, number[]>> = {};
  for (const kind of kinds) {
    const hits = found.get(`ours_${kind}`);
    if (!hits) scans.push(kind);
    else if (hits.length) ids[kind] = hits.map((h) => Number(h.id));
  }
  const indexed = KINDS.filter((kind) => ids[kind]?.length);
  const [scanned, fetched] = await Promise.all([
    scans.length ? cached(batchKey(termKey, "scan", scans, q), () => repo.searchCatalogRows(scans, q)) : emptyRows(),
    indexed.length ? cached(batchKey(termKey, "ids", indexed, q), () => repo.catalogRowsByIds(ids)) : emptyRows(),
  ]);
  return {
    artists: [...scanned.artists, ...fetched.artists],
    albums: [...scanned.albums, ...fetched.albums],
    tracks: [...scanned.tracks, ...fetched.tracks],
  };
}

const emptyRows = (): repo.CatalogRows => ({ artists: [], albums: [], tracks: [] });

// how deep paging goes into the blended ranking
const MAX_RANKED = 400;
type Kind = repo.CatalogKind;
const KINDS: Kind[] = ["artists", "albums", "tracks"];
const CACHED_TYPES = new Set(["all", "tags", ...KINDS]);

// Ours and MusicBrainz's for every kind wanted, in one trip to the search index. A missing entry means look elsewhere.
async function lookUp(kinds: Kind[], q: Query): Promise<Map<string, Hit<unknown>[]>> {
  if (!esOn || !kinds.length) return new Map();
  const asks = kinds.flatMap((k) => [
    { index: `ours_${k}`, term: q.term, size: q.limit, from: q.offset },
    { index: `mb_${k}`, term: q.term, size: 60 },
  ]);
  const got = await findAll(asks).catch((e) => {
    console.error(e);
    return [];
  });
  return new Map(asks.flatMap((a, i) => (got[i] ? [[a.index, got[i]] as const] : [])));
}

// MusicBrainz's own copy gets 800ms (a fresh connection through the tunnel takes most of that); past that the page
// shows ours alone.
const inTime = <T>(ask: () => Promise<T[]>): Promise<T[]> =>
  Promise.race([ask().catch(() => []), new Promise<T[]>((r) => setTimeout(() => r([]), 800))]);
