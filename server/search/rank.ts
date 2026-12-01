import type { ArtistHit, TitleHit } from "../metadata/mbdb";
import type { FoundArtist } from "../../shared/search";
import { digits } from "./numbers";

// Must match mbkey() in the MusicBrainz copy.
export const looseKey = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/^the /, "");

// spelled-out numbers count as digits, so "two phones" finds "2 phones"
const searchKey = (s: string) => digits(looseKey(s));

function textScore(key: string, q: string): number {
  if (key === q) return 70;
  if (key.startsWith(q + " ")) return 55; // the whole first word(s): "aphex" in "aphex twin"
  if (key.startsWith(q)) return 40;
  if ((" " + key).includes(" " + q)) return 30; // a later word starts with it
  return 10;
}

const lengthPenalty = (key: string, q: string) => Math.min(15, Math.max(0, key.length - q.length) * 0.4);
const keyScore = (key: string, q: string) => textScore(key, q) - lengthPenalty(key, q);

// a credit shared with someone: "Kendrick Lamar, SZA", "Maroon 5 feat. Cardi B", "Playboi Carti & The Weeknd"
const SHARED = /[,;&/+•·]|\b(feat|ft|featuring|with|and|x|vs)\b/i;

// names of uploads, fan pages and tribute acts rather than artists: "Radiohead - Topic", "Radiohead • Lossless"
const JUNK =
  /( - topic$|•|\||\blossless\b|\bvevo\b|\bofficial\b|\bfan ?(page|club|account)?\b|\bcover(s|ed)?\b|\btribute\b|\bkaraoke\b|\bsucks\b|\bunofficial\b|\bbootlegs?\b|\bleaks?\b|\barchive\b|\btopic$)/i;
const junkWords =
  /^(\d+|ii|iii|tribute|cover|covers|band|fans?|sucks|lossless|topic|official|vevo|archive|leaks?|brasil|brazil|br|mx)$/;

type Ranked = { a: FoundArtist; score: number; key: string; releases: number; mbOnly: boolean };

const fame = (s: Ranked) => s.a.listeners + s.releases;

// a credit shared by a better known artist listed above it, who is what was looked for; MusicBrainz knowing it
// as an artist with releases of its own keeps it (Florence + the Machine, Simon & Garfunkel)
function isShared(s: Ranked, known: Map<string, number>): boolean {
  if (s.releases !== 0 || !SHARED.test(s.a.name)) return false;
  const words = s.key.split(" ");
  const minimum = 3 * (fame(s) + 1);
  for (let start = 0; start < words.length; start++) {
    for (let end = start + 1; end <= words.length; end++) {
      if (start === 0 && end === words.length) continue;
      if ((known.get(words.slice(start, end).join(" ")) ?? 0) >= minimum) return true;
    }
  }
  return false;
}

// A shared credit, or for one only MusicBrainz knows: a placeholder ("[unknown]"), a junk name, or a much better known artist's name with junk after it
// ("radiohead 3", "radiohead cover brasil", "aphextwinsucks"; blink-182 stays, it is better known than Blink).
function isJunk(s: Ranked, known: Map<string, number>, prefixes: Map<string, Map<string, number>>): boolean {
  if (isShared(s, known)) return true;
  if (!s.mbOnly) return false;
  if (/^\[.*\]$/.test(s.a.name) || JUNK.test(s.a.name)) return true;
  const flat = s.key.replace(/ /g, "");
  const minimum = 5 * (s.releases + 1);
  for (let length = 0; length <= flat.length; length++) {
    const prefix = flat.slice(0, length);
    const matches = prefixes.get(prefix);
    if (!matches) continue;
    for (const [key, releases] of matches) {
      if (releases < minimum) continue;
      const base = s.key.startsWith(key + " ") ? key : prefix;
      const subject = base === key ? s.key : flat;
      if (base === subject) continue;
      const rest = subject.slice(base.length).trim();
      if (rest.split(" ").every((w) => junkWords.test(w)) || /^(sucks|fan|tribute|cover)/.test(rest)) return true;
    }
  }
  return false;
}

export function rankArtists(ours: FoundArtist[], theirs: ArtistHit[], typed: string, limit: number): FoundArtist[] {
  const q = searchKey(typed);
  // several MusicBrainz artists can share a name: ours is taken to be the best known of them
  const known = new Map<string, ArtistHit>();
  for (const h of theirs) {
    const key = searchKey(h.name);
    const had = known.get(key);
    if (!had || h.releases > had.releases) known.set(key, h);
  }
  const scored: Ranked[] = [];
  const seen = new Set<string>();
  for (const a of ours) {
    const key = searchKey(a.name);
    const mb = known.get(key);
    seen.add(key);
    const text = keyScore(key, q) + 8;
    const ourFame = 14 * Math.log10(1 + a.listeners) + (a.image ? 4 : 0);
    const mbFame = mb ? 10 * Math.log10(1 + mb.releases) + (mb.spotify ? 5 : 0) : 0;
    const score = text + ourFame + mbFame;
    scored.push({ a, score, key, releases: mb?.releases ?? 0, mbOnly: false });
  }
  for (const h of theirs) {
    const key = searchKey(h.name);
    if (seen.has(key)) continue;
    seen.add(key);
    const text = keyScore(digits(h.key), q) - (h.viaAlias ? 8 : 0);
    const fame = 10 * Math.log10(1 + h.releases) + (h.spotify ? 5 : 0);
    const a = { id: 0, name: h.name, image: null, listeners: 0 };
    scored.push({ a, score: text + fame, key, releases: h.releases, mbOnly: true });
  }
  scored.sort((x, y) => y.score - x.score);
  const kept: Ranked[] = [];
  const knownFame = new Map<string, number>();
  const prefixes = new Map<string, Map<string, number>>();
  for (const s of scored) {
    if (kept.length >= limit) break;
    if (isJunk(s, knownFame, prefixes)) continue;
    kept.push(s);
    knownFame.set(s.key, Math.max(knownFame.get(s.key) ?? 0, fame(s)));
    const flat = s.key.replace(/ /g, "");
    let matches = prefixes.get(flat);
    if (!matches) prefixes.set(flat, (matches = new Map()));
    matches.set(s.key, Math.max(matches.get(s.key) ?? 0, s.releases));
  }
  // artists only MusicBrainz knows have no id here: they carry a negative one (opening one files it, see server/metadata)
  return kept.map((s, i) => (s.a.id ? s.a : { ...s.a, id: -(i + 1) }));
}

type Titled = { id: number; title: string; artist: string; image: string | null; listeners: number };

/** Ours and MusicBrainz's albums or tracks in one list; ones only MusicBrainz knows get negative ids like artists. */
export function rankTitles<T extends Titled>(
  ours: T[],
  theirs: TitleHit[],
  typed: string,
  limit: number,
  stub: (h: TitleHit) => T
): T[] {
  const q = searchKey(typed);
  const both = (title: string, artist: string) => `${searchKey(title)}\n${searchKey(artist)}`;
  const known = new Map<string, TitleHit>();
  for (const h of theirs) {
    const k = both(h.title, h.artist);
    if (!known.has(k)) known.set(k, h);
  }
  // what was typed may be the title, the artist ("radiohead" lists Radiohead's best known) or both ("radiohead creep")
  const text = (title: string, artist: string) => {
    const t = searchKey(title);
    const a = searchKey(artist);
    return Math.max(keyScore(t, q), keyScore(a, q) - 5, keyScore(`${a} ${t}`, q), keyScore(`${t} ${a}`, q));
  };
  const fame = (h: TitleHit | undefined) => (h ? 10 * Math.log10(1 + h.n) : 0);
  const scored = ours.map((t) => {
    const k = both(t.title, t.artist);
    const mb = known.get(k);
    known.delete(k);
    return { t, score: text(t.title, t.artist) + 8 + 14 * Math.log10(1 + t.listeners) + (t.image ? 4 : 0) + fame(mb) };
  });
  for (const h of known.values()) scored.push({ t: stub(h), score: text(h.title, h.artist) + fame(h) });
  scored.sort((x, y) => y.score - x.score);
  return scored.slice(0, limit).map((s, i) => (s.t.id ? s.t : { ...s.t, id: -(i + 1) }));
}
