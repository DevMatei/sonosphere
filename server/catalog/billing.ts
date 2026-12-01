import * as Sentry from "@sentry/bun";
import * as mbdb from "../metadata/mbdb";
import { norm } from "../util";

/** Who a scrobble is credited to: the lead artist and anyone else on the track. */
export type Billing = { artist: string; guests: string[] };

// "Toby Fox feat. Camellia", "Bladee (ft. Ecco2K)"
const FEAT = /^(.+?)\s+[([]?\s*(?:feat\.?|ft\.?|featuring)\s+(.+?)\s*[)\]]?$/i;
// "Song (feat. Someone)", "Song [with Someone]", "Song ft. Someone"
const TITLE_FEAT = /[([]\s*(?:feat\.?|ft\.?|featuring|with)\s+([^)\]]+)[)\]]|\s(?:feat\.?|ft\.?|featuring)\s+(.+)$/i;
// "Bladee & Ecco2K", "Cynthoni, Sewerslvt", "Skrillex x Fred again..", "A / B"; the separators are kept
const JOINT = /(\s*[,;]\s*|\s+(?:&|\/|\+|x|×|and|with|vs\.?)\s+)/i;
const LIST = /^\s*[,;]\s*$/;
// "Willie Nelson & Family" is one act
const COMPANY = new Set([
  "friends",
  "co",
  "co.",
  "company",
  "family",
  "band",
  "the band",
  "orchestra",
  "his orchestra",
]);

const knowledge = new Map<string, boolean>();
const KNOWLEDGE_LIMIT = 20_000;

/** Which names MusicBrainz knows as artists, or null while it can't be asked. */
async function known(names: string[]): Promise<Set<string> | null> {
  if (!mbdb.available()) return null;
  const answers = new Map<string, boolean>();
  const ask = names.filter((name) => {
    const key = norm(name);
    const cached = knowledge.get(key);
    if (cached === undefined) return true;
    answers.set(key, cached);
    return false;
  });
  if (ask.length) {
    try {
      const found = await mbdb.knownArtists(ask);
      for (const name of ask) {
        const key = norm(name);
        const exists = found.has(name);
        answers.set(key, exists);
        knowledge.set(key, exists);
      }
      for (const key of knowledge.keys()) {
        if (knowledge.size <= KNOWLEDGE_LIMIT) break;
        knowledge.delete(key);
      }
    } catch (e) {
      if (mbdb.isConnectionError(e)) mbdb.pause(e);
      else {
        console.error("billing:", e);
        Sentry.captureException(e);
      }
      return null;
    }
  }
  return new Set(names.filter((name) => answers.get(norm(name))));
}

// "Tyler, The Creator" and "Simon & Garfunkel" are one artist; only split when each part is a known artist and the whole isn't
async function apart(name: string): Promise<string[]> {
  const bits = name.split(JOINT);
  const parts: string[] = [];
  const seps: string[] = [];
  for (let i = 0; i < bits.length; i += 2) {
    const part = bits[i]!.trim();
    if (!part) continue;
    if (parts.length) seps.push(bits[i - 1]!);
    parts.push(part);
  }
  if (parts.length < 2 || parts.some((p) => COMPANY.has(norm(p)))) return [name];
  // "Kanye West; Kanye West" is a repeated tag, "Johnson & Johnson" a name
  if (new Set(parts.map(norm)).size === 1 && !seps.every((s) => LIST.test(s))) return [name];
  // "Choir of King's College, Cambridge" has a comma of its own
  const pair = (i: number) => (LIST.test(seps[i]!) ? `${parts[i]}${seps[i]!.trim()} ${parts[i + 1]}` : null);
  const pairs = seps.map((_, i) => pair(i)).filter((p): p is string => p !== null);
  const k = await known([name, ...parts, ...pairs]);
  if (!k || k.has(name)) return [name];
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const joined = i < seps.length ? pair(i) : null;
    if (joined && k.has(joined)) {
      out.push(joined);
      i++;
    } else out.push(parts[i]!);
  }
  return out.every((p) => k.has(p)) ? out : [name];
}

export async function billing(artist: string, track: string): Promise<Billing> {
  let lead = artist;
  let guests: string[] = [];
  const feat = FEAT.exec(artist);
  // without MusicBrainz a "feat." still splits; with it, a name it knows whole ("ROUND TABLE featuring Nino") stays
  if (feat && !(await known([artist]))?.has(artist)) {
    lead = feat[1]!;
    guests = await apart(feat[2]!);
  }
  const [first, ...rest] = await apart(lead);
  const titled = TITLE_FEAT.exec(track);
  const named = titled ? await apart((titled[1] ?? titled[2])!.trim()) : [];
  const seen = new Set([norm(first!)]);
  const others = [...rest, ...guests, ...named].filter((g) => {
    const n = norm(g);
    if (!n || seen.has(n)) return false;
    seen.add(n);
    return true;
  });
  return { artist: first!, guests: others };
}
