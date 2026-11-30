import { ipOf, limitWindows, paging, Router } from "../http";
import { norm } from "../util";
import * as repo from "./repo";
import * as mbdb from "../metadata/mbdb";
import { rankArtists, rankTitles } from "./rank";
import type { SearchResults } from "../../shared/search";
import { wantBare, wantCovers } from "../metadata/wanted";
import { esOn, findAll, type Hit } from "./es";
import { createHash } from "node:crypto";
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
  // Keep account visibility and listening privacy changes effective even on cache hits.
  const [result, users] = await Promise.all([
    cachedSearch(type, q),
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
  tracks: Awaited<ReturnType<typeof repo.trackPlaycounts>>;
  more: Omit<NonNullable<SearchResults["more"]>, "users">;
};
const pending = new Map<string, Promise<CatalogResults>>();

function cachedSearch(type: string, q: Query): Promise<CatalogResults> {
  if (!CACHED_TYPES.has(type)) return searchCatalog(type, q);
  const hash = createHash("sha256")
    .update(JSON.stringify([type, q.term, q.limit, q.offset]))
    .digest("base64url");
  const key = `search:catalog:v1:${hash}`;
  const running = pending.get(key);
  if (running) return running;
  const lookup = loadCatalog(key, type, q).finally(() => pending.delete(key));
  pending.set(key, lookup);
  return lookup;
}

async function loadCatalog(key: string, type: string, q: Query): Promise<CatalogResults> {
  const cached = await getJson<CatalogResults>(key);
  if (cached) return cached;
  const result = await searchCatalog(type, q);
  await setJson(key, result, 15_000);
  return result;
}

async function searchCatalog(type: string, q: Query): Promise<CatalogResults> {
  const { term } = q;
  // Every page ranks the same blend of ours and MusicBrainz's from the top, then shows its own slice of it, so
  // nothing repeats or goes missing between pages.
  // one past the page, to tell whether another page exists
  const depth = Math.min(q.offset + q.limit + 1, MAX_RANKED);
  const ranked = { term, limit: Math.max(depth, 30), offset: 0 };
  const page = <T>(all: T[]) => all.slice(q.offset, q.offset + q.limit + 1);
  const want = (t: string) => type === "all" || type === t;
  const found = await lookUp(KINDS.filter(want), ranked);
  const ours = <T>(kind: Kind, byId: (ids: number[]) => Promise<T[]>, scan: (q: Query) => Promise<T[]>) => {
    const hits = found.get(`ours_${kind}`);
    if (!hits) return scan(ranked);
    return hits.length ? byId(hits.map((h) => Number(h.id))) : Promise.resolve([]);
  };
  const theirs = <T, D>(kind: Kind, hit: (d: D) => T, scan: () => Promise<T[]>): Promise<T[]> => {
    const hits = found.get(`mb_${kind}`);
    if (hits) return Promise.resolve(hits.map((h) => hit(h.doc as D)));
    return mbdb.mbdbOn ? inTime(scan) : Promise.resolve([]);
  };

  const artists = async () => {
    const [mine, mb] = await Promise.all([
      ours("artists", repo.artistsById, repo.searchArtists),
      theirs(
        "artists",
        (d: mbdb.IndexedArtist) => mbdb.artistHit(d, term),
        () => mbdb.searchArtists(term)
      ),
    ]);
    return page(
      rankArtists(
        wantBare("artist", mine, (r) => r.id),
        mb,
        term,
        depth
      )
    );
  };
  const albums = async () => {
    const [mine, mb] = await Promise.all([
      ours("albums", repo.albumsById, repo.searchAlbums),
      theirs("albums", mbdb.titleHit, () => mbdb.searchAlbums(term)),
    ]);
    const kept = wantBare("album", mine, (r) => r.id);
    const all = rankTitles(kept, mb, term, depth, (h) => ({
      id: 0,
      title: h.title,
      artist: h.artist,
      image: null,
      listeners: 0,
    }));
    return page(all);
  };
  const tracks = async () => {
    const [mine, mb] = await Promise.all([
      ours("tracks", repo.tracksById, repo.searchTracks),
      theirs("tracks", mbdb.titleHit, () => mbdb.searchTracks(term)),
    ]);
    const kept = wantCovers(mine, (r) => r.id);
    const all = rankTitles(kept, mb, term, depth, (h) => ({
      id: 0,
      title: h.title,
      artist: h.artist,
      album: null,
      image: null,
      duration: h.seconds,
      listeners: 0,
    }));
    return page(all);
  };
  const none = () => Promise.resolve([]);
  const [a, l, t, tags] = await Promise.all([
    want("artists") ? artists() : none(),
    want("albums") ? albums() : none(),
    want("tracks") ? tracks() : none(),
    want("tags") ? repo.searchTags({ ...q, limit: q.limit + 1 }) : none(),
  ]);
  const shown = <T>(xs: T[]) => xs.slice(0, q.limit);
  return {
    artists: shown(a),
    albums: shown(l),
    tracks: await repo.trackPlaycounts(shown(t)),
    tags: shown(tags),
    more: {
      artists: a.length > q.limit,
      albums: l.length > q.limit,
      tracks: t.length > q.limit,
      tags: tags.length > q.limit,
    },
  };
}

// how deep paging goes into the blended ranking
const MAX_RANKED = 400;
type Kind = "artists" | "albums" | "tracks";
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
