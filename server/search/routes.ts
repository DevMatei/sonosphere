import { ipOf, limitWindows, paging, Router } from "../http";
import { norm } from "../util";
import * as repo from "./repo";
import * as mbdb from "../metadata/mbdb";
import { rankArtists, rankTitles } from "./rank";
import type { SearchResults } from "../../shared/search";
import { wantBare, wantCovers } from "../metadata/wanted";
import { esOn, findAll, type Hit } from "./es";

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
  // Every page ranks the same blend of ours and MusicBrainz's from the top, then shows its own slice of it, so
  // nothing repeats or goes missing between pages.
  // one past the page, to tell whether another page exists
  const depth = Math.min(q.offset + q.limit + 1, MAX_RANKED);
  const ranked = { term, limit: Math.max(depth, 30), offset: 0 };
  const page = <T>(all: T[]) => all.slice(q.offset, q.offset + q.limit + 1);
  const want = (t: string) => type === "all" || type === t;
  const viewer = c.user?.id ?? 0;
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
      ours(
        "tracks",
        (ids) => repo.tracksById(ids, viewer),
        (x) => repo.searchTracks(x, viewer)
      ),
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
      playcount: 0,
      loved: 0,
    }));
    return page(all);
  };
  const none = () => Promise.resolve([]);
  const [a, l, t, tags, users] = await Promise.all([
    want("artists") ? artists() : none(),
    want("albums") ? albums() : none(),
    want("tracks") ? tracks() : none(),
    want("tags") ? repo.searchTags({ ...q, limit: q.limit + 1 }) : none(),
    want("users") ? repo.searchUsers({ ...q, limit: q.limit + 1 }) : none(),
  ]);
  const shown = <T>(xs: T[]) => xs.slice(0, q.limit);
  const more = { artists: a.length, albums: l.length, tracks: t.length, tags: tags.length, users: users.length };
  return {
    artists: shown(a),
    albums: shown(l),
    tracks: shown(t),
    tags: shown(tags),
    users: shown(users),
    more: Object.fromEntries(Object.entries(more).map(([k, n]) => [k, n > q.limit])) as Required<SearchResults>["more"],
    ...pg,
  };
});

type Query = { term: string; limit: number; offset: number };
// how deep paging goes into the blended ranking
const MAX_RANKED = 400;
type Kind = "artists" | "albums" | "tracks";
const KINDS: Kind[] = ["artists", "albums", "tracks"];

// Ours and MusicBrainz's for every kind wanted, in one trip to the search index. A missing entry means look elsewhere.
async function lookUp(kinds: Kind[], q: Query): Promise<Map<string, Hit<unknown>[]>> {
  if (!esOn) return new Map();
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
