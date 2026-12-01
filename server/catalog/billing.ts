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
type Answer = boolean | null;
let queued = new Map<string, string>();

async function loadQueued(): Promise<void> {
  const batch = queued;
  queued = new Map();
  try {
    if (!mbdb.available()) return;
    const found = await mbdb.knownArtists([...batch.values()]);
    for (const [key, name] of batch) knowledge.set(key, found.has(name));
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
  }
}

// Cached answers only: ingestion never waits for MusicBrainz; the first spelling queues a background fill for later plays.
function known(name: string): Answer {
  const key = norm(name);
  const cached = knowledge.get(key);
  if (cached !== undefined) return cached;
  if (!mbdb.available()) return null;
  if (!queued.size) queueMicrotask(() => void loadQueued());
  queued.set(key, name);
  return null;
}

function joint(name: string) {
  const bits = name.split(JOINT);
  const parts: string[] = [];
  const seps: string[] = [];
  for (let i = 0; i < bits.length; i += 2) {
    const part = bits[i]!.trim();
    if (!part) continue;
    if (parts.length) seps.push(bits[i - 1]!);
    parts.push(part);
  }
  if (parts.length < 2 || parts.some((p) => COMPANY.has(norm(p)))) return { name, parts: [], pairs: [] };
  // "Kanye West; Kanye West" is a repeated tag, "Johnson & Johnson" a name
  if (new Set(parts.map(norm)).size === 1 && !seps.every((s) => LIST.test(s))) return { name, parts: [], pairs: [] };
  // "Choir of King's College, Cambridge" has a comma of its own
  const pairs = seps.map((sep, i) => (LIST.test(sep) ? `${parts[i]}${sep.trim()} ${parts[i + 1]}` : null));
  return { name, parts, pairs };
}

// Only split when each part is a known artist and the whole isn't.
function apart({ name, parts, pairs }: ReturnType<typeof joint>, answers: Map<string, Answer>): string[] {
  if (!parts.length || answers.get(norm(name)) !== false) return [name];
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const joined = pairs[i];
    if (joined) {
      const answer = answers.get(norm(joined));
      if (answer === null || answer === undefined) return [name];
      if (answer) {
        out.push(joined);
        i++;
        continue;
      }
    }
    out.push(parts[i]!);
  }
  return out.every((p) => answers.get(norm(p))) ? out : [name];
}

export async function billing(artist: string, track: string): Promise<Billing> {
  const feat = FEAT.exec(artist);
  const titled = TITLE_FEAT.exec(track);
  const whole = feat ? null : joint(artist);
  const lead = feat && joint(feat[1]!);
  const featured = feat && joint(feat[2]!);
  const named = titled && joint((titled[1] ?? titled[2])!.trim());
  const candidates = new Map<string, string>();
  if (feat) candidates.set(norm(artist), artist);
  for (const credit of [whole, lead, featured, named]) {
    if (!credit?.parts.length) continue;
    for (const name of [credit.name, ...credit.parts, ...credit.pairs]) {
      if (name) candidates.set(norm(name), name);
    }
  }
  const answers = new Map<string, Answer>();
  for (const [key, name] of candidates) answers.set(key, known(name));
  // Explicit features still split when a lookup fails.
  const split = lead && !answers.get(norm(artist));
  const [first, ...rest] = split ? apart(lead, answers) : whole ? apart(whole, answers) : [artist];
  const guests = featured && split ? apart(featured, answers) : [];
  const titleGuests = named ? apart(named, answers) : [];
  const seen = new Set([norm(first!)]);
  const others = [...rest, ...guests, ...titleGuests].filter((g) => {
    const n = norm(g);
    if (!n || seen.has(n)) return false;
    seen.add(n);
    return true;
  });
  return { artist: first!, guests: others };
}
