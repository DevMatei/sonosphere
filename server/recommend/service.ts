import { createHash } from "node:crypto";
import type { TopTrack } from "../../shared/listening";
import type {
  Neighbour,
  Recommendation,
  RecommendationReason,
  RecommendedTrack,
  SimilarArtist,
  Taste,
  TasteLabel,
} from "../../shared/recommend";
import { topTagNamesByItem } from "../tags/repo";
import { exclusive, getJson, setJson } from "../kv";
import { now } from "../util";
import { withCosmetics } from "../users/appearance";
import { dislikeWeight } from "./dislikes";
import { scoresFor } from "./model";
import * as repo from "./repo";
import { wantBare, wantCovers } from "../metadata/wanted";

export const similarArtists = async (artistId: number, limit = 12): Promise<SimilarArtist[]> =>
  wantBare("artist", await repo.similarArtistRows(artistId, limit), (r) => r.id);

async function similarTrackCandidates(artistId: number): Promise<number[][]> {
  const key = `similar-track-candidates:${artistId}`;
  const cached = await getJson<number[][]>(key);
  if (cached) return cached;

  const close = await repo.similarIds(artistId, 6);
  const sources = [artistId, ...close.map((s) => s.id)];
  const top = await repo.topTrackIdsByArtist(sources, 5);
  const candidates = sources.map((id, i) => (top.get(id) ?? []).slice(0, i === 0 ? 5 : 3));
  await setJson(key, candidates, 10 * 60_000);
  return candidates;
}

/** More by the same artist, then the top tracks of the closest artists. */
export async function similarTracks(trackId: number, artistId: number, viewerId = 0, limit = 10): Promise<TopTrack[]> {
  const candidates = await similarTrackCandidates(artistId);
  const ids = candidates.flatMap((group, i) => group.filter((id) => id !== trackId).slice(0, i === 0 ? 4 : 2));
  const ranked = ids.slice(0, limit);
  const cards = new Map((await repo.trackCards(ranked, viewerId)).map((card) => [card.id, card]));
  const items = ranked.map((id) => cards.get(id)).filter((card): card is TopTrack => card !== undefined);
  return wantCovers(items, (t) => t.id);
}

export async function neighbours(userId: number, limit = 20): Promise<Neighbour[]> {
  const rows = await withCosmetics(await repo.neighbourRows(userId, limit));
  const shared = await repo.sharedArtistsByNeighbour(
    userId,
    rows.map((row) => row.id),
    3
  );
  return rows.map((row) => ({ ...row, shared: shared.get(row.id) ?? [] }));
}

function label(score: number): TasteLabel {
  if (score > 0.85) return "Super";
  if (score > 0.7) return "Very High";
  if (score > 0.5) return "High";
  if (score > 0.3) return "Medium";
  if (score > 0.12) return "Low";
  return "Very Low";
}

const TASTE_FOR = 3 * 60_000;
const TASTE_LEASE = 5_000;

async function computeTaste(a: number, b: number, key: string): Promise<Taste> {
  const [score, artists] = await Promise.all([repo.userSimilarity(a, b), repo.sharedArtists(a, b, 5)]);
  const match = { score, label: label(score), artists };
  await setJson(key, match, TASTE_FOR);
  return match;
}

export async function taste(a: number, b: number): Promise<Taste> {
  const key = `taste:${a}:${b}`;
  const cached = await getJson<Taste>(key);
  if (cached) return cached;
  const refreshed = await exclusive(
    key,
    TASTE_LEASE,
    async () => (await getJson<Taste>(key)) ?? computeTaste(a, b, key)
  );
  if (refreshed) return refreshed;
  const deadline = performance.now() + 1_000;
  while (performance.now() < deadline) {
    const shared = await getJson<Taste>(key);
    if (shared) return shared;
    await Bun.sleep(20);
  }
  return computeTaste(a, b, key);
}

// Recommendations blend three sources (similar artists, neighbours' listening, the learned model), each weighted by
// how much it has to go on, so a small site leans on similar artists and the others take over as listening builds up.

const DAY = 86_400;
const SEEDS = 50;
const ALL_TIME_SEED_CANDIDATES = 200;
// played this often or more = already known, never suggested
const KNOWN = 3;
const POOL = 150;
const NEIGHBOURS_TRUSTED = 5;
// how strongly a pick is held back for resembling one already chosen
const VARIETY = 0.25;
// share of the seeds that comes from recent listening rather than all-time
const LATELY = 0.5;

type Seed = { id: number; name: string; w: number };

// part all-time, part recent (plays fade over about six weeks), so a change in taste shows within days
function seedsFor(
  mine: { id: number; name: string; c: number }[],
  recent: { id: number; name: string | null; w: number }[]
): Seed[] {
  const lately = recent.length ? LATELY : 0;
  const maxAll = Math.log1p(mine[0]?.c ?? 1);
  const maxRecent = Math.log1p(Math.max(...recent.map((r) => r.w), 0));
  const w = new Map<number, number>();
  const names = new Map(mine.map((r) => [r.id, r.name]));
  for (const r of mine) w.set(r.id, ((1 - lately) * Math.log1p(r.c)) / maxAll);
  for (const r of recent) {
    if (r.name === null) continue;
    names.set(r.id, r.name);
    w.set(r.id, (w.get(r.id) ?? 0) + (lately * Math.log1p(r.w)) / (maxRecent || 1));
  }
  return [...w.entries()]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, SEEDS)
    .map(([id, weight]) => ({ id, name: names.get(id)!, w: weight }));
}

/** Divides every value by the largest, so sources on different scales can be blended. */
function scaled(m: Map<number, number>): Map<number, number> {
  let top = 0;
  for (const v of m.values()) {
    if (v > top) top = v;
  }
  if (top <= 0) return new Map();
  return new Map([...m].map(([k, v]) => [k, Math.max(0, v) / top]));
}

// big names resemble everything; this halves them at about a million listeners
const popularity = (listeners: number) => 1 / (1 + 0.15 * Math.log1p(listeners));

type Ranked = { recommendations: Recommendation[]; seeds: Seed[] };

// "not interested": the item never comes back, and its artist is held back by the summed weight of everything
// dismissed by them (an artist dismissed outright, or enough of their songs, is gone altogether)
export type Feedback = {
  stamp: string;
  tracks: Set<number>;
  albums: Set<number>;
  gone: Set<number>;
  weight: Map<number, number>;
};

const FEEDBACK_TTL = 60_000;
const FEEDBACK_LIMIT = 1024;
const feedbackCache = new Map<number, { version: string | null; expiresAt: number; value: Promise<Feedback> }>();

export async function feedback(userId: number): Promise<Feedback> {
  const version = await repo.dislikeVersion(userId);
  const at = Date.now();
  const cached = feedbackCache.get(userId);
  if (cached && cached.version === version && cached.expiresAt > at) return cached.value;

  const value = readFeedback(userId).catch((error: unknown) => {
    if (feedbackCache.get(userId)?.value === value) feedbackCache.delete(userId);
    throw error;
  });
  feedbackCache.delete(userId);
  feedbackCache.set(userId, { version, expiresAt: at + FEEDBACK_TTL, value });
  if (feedbackCache.size > FEEDBACK_LIMIT) {
    const oldest = feedbackCache.keys().next();
    if (!oldest.done) feedbackCache.delete(oldest.value);
  }
  return value;
}

async function readFeedback(userId: number): Promise<Feedback> {
  const rows = await repo.dislikes(userId);
  const at = now();
  const weight = new Map<number, number>();
  const gone = new Set<number>();
  const tracks = new Set<number>();
  const albums = new Set<number>();
  let latest = 0;
  const parts: string[] = [];
  for (const r of rows) {
    weight.set(r.artist, (weight.get(r.artist) ?? 0) + dislikeWeight(r.kind, r.at, at));
    if (r.kind === "artist") gone.add(r.artist);
    else if (r.kind === "album") albums.add(r.id);
    else tracks.add(r.id);
    latest = Math.max(latest, r.at);
    parts.push(`${r.kind}:${r.id}:${r.artist}:${r.at}`);
  }
  for (const [id, w] of weight) {
    if (w >= 1) gone.add(id);
  }
  const hash = createHash("sha1").update(parts.sort().join("\n")).digest("base64url");
  return { stamp: `${rows.length}.${latest}.${hash}`, tracks, albums, gone, weight };
}

const heldBack = (fb: Feedback, artistId: number) => Math.max(0, 1 - (fb.weight.get(artistId) ?? 0));

// artists close to a dismissed one lose up to this share, scaled by how close and how firmly dismissed
const SPREAD = 0.5;
type Via = Recommendation["via"];

// cheap enough to redo every few minutes, too slow to redo on every page view
const RANKED_FOR = 10 * 60_000;

async function knownArtists(userId: number): Promise<Set<number>> {
  const key = `known-artists:${userId}`;
  const cached = await getJson<number[]>(key);
  if (cached) return new Set(cached);
  const ids = (await repo.knownArtists(userId, KNOWN)).map((row) => row.id);
  await setJson(key, ids, RANKED_FOR);
  return new Set(ids);
}

async function recentSeeds(userId: number) {
  const key = `rec-seeds:${userId}`;
  const cached = await getJson<Awaited<ReturnType<typeof repo.recentWeights>>>(key);
  if (cached) return cached;
  const recent = await repo.recentWeights(userId, now() - 180 * DAY, 45 * DAY, 5000);
  await setJson(key, recent, RANKED_FOR);
  return recent;
}

async function rankArtists(userId: number, limit: number, fb: Feedback): Promise<Ranked> {
  const key = `recs:v2:${userId}:${limit}:${fb.stamp}`;
  const cached = await getJson<Ranked>(key);
  if (cached) return cached;
  const ranked = await rankFresh(userId, limit, fb);
  await setJson(key, ranked, RANKED_FOR);
  return ranked;
}

async function rankFresh(userId: number, limit: number, fb: Feedback): Promise<Ranked> {
  const [mine, recent, known] = await Promise.all([
    repo.topLibraryArtists(userId, ALL_TIME_SEED_CANDIDATES),
    recentSeeds(userId),
    knownArtists(userId),
  ]);
  if (!mine.length) return { recommendations: [], seeds: [] };
  const seeds = seedsFor(mine, recent);
  const seedById = new Map(seeds.map((s) => [s.id, s]));
  const [similarity, nbRows, nbCount, learned] = await Promise.all([
    repo.similarFor([...new Set([...seedById.keys(), ...fb.weight.keys()])]),
    repo.neighbourArtists(userId, 30, 100),
    repo.neighbourCount(userId),
    scoresFor(userId),
  ]);
  const similar = similarity.filter((row) => seedById.has(row.from));
  const nearDisliked = similarity.filter((row) => fb.weight.has(row.from));
  const fresh = (id: number) => !known.has(id) && !fb.gone.has(id);
  const hold = new Map<number, number>();
  for (const m of nearDisliked) {
    const firm = Math.min(1, fb.weight.get(m.from) ?? 0);
    hold.set(m.id, (hold.get(m.id) ?? 1) * (1 - SPREAD * firm * m.score));
  }

  // artists like yours
  const item = new Map<number, number>();
  const because = new Map<number, Map<string, number>>();
  for (const m of similar) {
    const seed = seedById.get(m.from);
    if (!seed || !fresh(m.id)) continue;
    const gain = seed.w * m.score;
    item.set(m.id, (item.get(m.id) ?? 0) + gain);
    if (!(gain > 0)) continue;
    let b = because.get(m.id);
    if (!b) {
      b = new Map();
      because.set(m.id, b);
    }
    b.set(seed.name, (b.get(seed.name) ?? 0) + gain);
  }

  // listeners like you
  const nb = new Map(nbRows.filter((r) => fresh(r.id)).map((r) => [r.id, r.w]));

  // the learned model: its own top picks, and its view of everything the other two suggested
  const als = new Map<number, number>();
  if (learned) {
    const { model, scores } = learned;
    const order: number[] = [];
    for (let i = 0; i < scores.length; i++) {
      if (fresh(model.ids[i]!)) order.push(i);
    }
    order.sort((a, b) => scores[b]! - scores[a]!);
    for (const i of order.slice(0, POOL)) als.set(model.ids[i]!, scores[i]!);
    for (const id of [...item.keys(), ...nb.keys()]) {
      const i = model.index.get(id);
      if (i !== undefined) als.set(id, scores[i]!);
    }
  }

  const wItem = 1;
  const wNb = 0.6 * Math.min(1, nbCount / NEIGHBOURS_TRUSTED);
  const wAls = 0.8 * (learned?.model.quality ?? 0);
  const sItem = scaled(item);
  const sNb = scaled(nb);
  const sAls = scaled(als);
  const blend = new Map<number, { score: number; via: Via }>();
  for (const id of new Set([...sItem.keys(), ...sNb.keys(), ...sAls.keys()])) {
    const parts: [Via, number][] = [
      ["similar", wItem * (sItem.get(id) ?? 0)],
      ["neighbours", wNb * (sNb.get(id) ?? 0)],
      ["taste", wAls * (sAls.get(id) ?? 0)],
    ];
    const score = parts.reduce((t, p) => t + p[1], 0);
    if (score <= 0) continue;
    const strongest = parts.reduce((a, b) => (b[1] > a[1] ? b : a));
    blend.set(id, { score, via: strongest[0] });
  }
  const pool = [...blend.entries()].sort((a, b) => b[1].score - a[1].score || a[0] - b[0]).slice(0, POOL);
  const poolIds = pool.map(([id]) => id);
  const [cardRows, poolSimilar] = await Promise.all([repo.artistCards(poolIds), repo.similarAmong(poolIds)]);
  const cards = new Map(cardRows.map((c) => [c.id, c]));
  const rel = new Map(
    pool
      .filter(([id]) => cards.has(id))
      .map(([id, e]) => [id, e.score * popularity(cards.get(id)!.listeners) * heldBack(fb, id) * (hold.get(id) ?? 1)])
  );
  const relScaled = scaled(rel);

  // variety: pick greedily, holding back candidates close to ones already picked
  const ids = [...relScaled.keys()];
  const inPool = new Set(ids);
  const neighbours = new Map<number, Map<number, number>>();
  const link = (a: number, b: number, score: number) => {
    let to = neighbours.get(a);
    if (!to) {
      to = new Map();
      neighbours.set(a, to);
    }
    if (score > (to.get(b) ?? 0)) to.set(b, score);
  };
  for (const s of poolSimilar) {
    if (!inPool.has(s.from) || !inPool.has(s.id)) continue;
    link(s.from, s.id, s.score);
    link(s.id, s.from, s.score);
  }
  const topSeeds = (id: number) => {
    const reasons = [...(because.get(id) ?? new Map<string, number>()).entries()];
    return reasons.sort((x, y) => y[1] - x[1]).map((x) => x[0]);
  };
  const picked: number[] = [];
  const left = new Set(ids);
  const nearest = new Map<number, number>();
  while (picked.length < limit && left.size) {
    let best = -1;
    let bestScore = -Infinity;
    for (const id of left) {
      const s = relScaled.get(id)! - VARIETY * (nearest.get(id) ?? 0);
      if (s > bestScore || (s === bestScore && id < best)) {
        best = id;
        bestScore = s;
      }
    }
    left.delete(best);
    picked.push(best);
    const close = neighbours.get(best);
    if (close) {
      for (const [id, score] of close) {
        if (left.has(id) && score > (nearest.get(id) ?? 0)) nearest.set(id, score);
      }
    }
  }

  const tagsByArtist = await topTagNamesByItem("artist", picked, 3);
  const recommendations = picked.map((id): Recommendation => {
    const because = topSeeds(id).slice(0, 2);
    const via = blend.get(id)!.via;
    const reason = via === "similar" ? (because.length ? { kind: via, artists: because } : undefined) : { kind: via };
    return {
      ...cards.get(id)!,
      because,
      tags: tagsByArtist.get(id) ?? [],
      via,
      reason,
    };
  });
  return { recommendations, seeds };
}

export async function recommendedArtists(userId: number, limit = 24): Promise<Recommendation[]> {
  return wantBare("artist", (await rankArtists(userId, limit, await feedback(userId))).recommendations, (r) => r.id);
}

/**
 * Top tracks of the recommended artists, tracks neighbours play that you never have, and a few unheard ones by
 * artists you already love. At most two per artist.
 */
export async function recommendations(
  userId: number,
  viewerId: number,
  artistLimit = 30,
  trackLimit = 30,
  fb?: Feedback
): Promise<{ artists: Recommendation[]; tracks: RecommendedTrack[] }> {
  fb ??= await feedback(userId);
  const { recommendations: artists, seeds } = await rankArtists(userId, artistLimit, fb);
  if (!artists.length && !seeds.length) return { artists: [], tracks: [] };
  const score = new Map<number, number>();
  const artistOf = new Map<number, number>();
  const evidence = new Map<number, { score: number; reason?: RecommendationReason }>();
  const add = (id: number, artist: number, s: number, reason?: RecommendationReason) => {
    if (fb.tracks.has(id) || fb.gone.has(artist)) return;
    const contribution = s * heldBack(fb, artist);
    score.set(id, (score.get(id) ?? 0) + contribution);
    artistOf.set(id, artist);
    if (contribution > (evidence.get(id)?.score ?? 0)) evidence.set(id, { score: contribution, reason });
  };
  const rankWeight = [1, 0.75, 0.55];
  const byRank = (r: number) => rankWeight[r - 1] ?? 0.5;

  const recIds = artists.slice(0, 20).map((a) => a.id);
  const recRank = new Map(recIds.map((id, i) => [id, 1 - i / Math.max(1, recIds.length)]));
  const recById = new Map(artists.map((a) => [a.id, a]));
  const favs = seeds.slice(0, 10);
  const favById = new Map(favs.map((s) => [s.id, s]));
  const [top, nbTracks, nbCount] = await Promise.all([
    repo.unplayedTopTracks([...new Set([...recIds, ...favById.keys()])], userId, 3),
    repo.neighbourTracks(userId, 30, 50),
    repo.neighbourCount(userId),
  ]);
  for (const t of top) {
    const rank = recRank.get(t.artist);
    const rec = recById.get(t.artist);
    if (rank !== undefined) {
      const reason = rec?.reason && { kind: "recommendedArtist" as const, artist: rec.name, reason: rec.reason };
      add(t.id, t.artist, rank * byRank(t.r), reason);
    }
    const fav = favById.get(t.artist);
    if (t.r <= 2 && fav) {
      add(t.id, t.artist, 0.35 * fav.w * byRank(t.r), { kind: "familiarArtist", artist: fav.name });
    }
  }

  const nbTop = Math.max(0, ...nbTracks.map((t) => t.w));
  const wNb = 0.9 * Math.min(1, nbCount / NEIGHBOURS_TRUSTED);
  if (nbTop > 0) {
    for (const t of nbTracks) add(t.id, t.artist, (wNb * t.w) / nbTop, { kind: "neighbours" });
  }

  const perArtist = new Map<number, number>();
  const chosen: number[] = [];
  const ranked = [...score.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  for (const [id] of ranked) {
    const a = artistOf.get(id)!;
    const n = perArtist.get(a) ?? 0;
    if (n >= 2) continue;
    perArtist.set(a, n + 1);
    chosen.push(id);
    if (chosen.length >= trackLimit) break;
  }
  const cards = new Map((await repo.trackCards(chosen, viewerId)).map((c) => [c.id, c]));
  const tracks = chosen.flatMap((id) => {
    const card = cards.get(id);
    const reason = evidence.get(id)?.reason;
    return card ? [reason ? { ...card, reason } : card] : [];
  });
  return { artists: wantBare("artist", artists, (a) => a.id), tracks: wantCovers(tracks, (t) => t.id) };
}
