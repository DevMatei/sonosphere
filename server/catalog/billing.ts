import * as Sentry from "@sentry/bun";
import * as mbdb from "../metadata/mbdb";
import { norm } from "../util";

/** Who a scrobble is credited to: the lead artist and anyone else on the track. */
export type Billing = { artist: string; guests: string[] };

// "Toby Fox feat. Camellia", "Bladee (ft. Ecco2K)"
const FEAT = /^(.+?)\s+[([]?\s*(?:feat\.?|ft\.?|featuring)\s+(.+?)\s*[)\]]?$/i;
// "Song (feat. Someone)", "Song [with Someone]", "Song ft. Someone"
const TITLE_FEAT = /[([]\s*(?:feat\.?|ft\.?|featuring|with)\s+([^)\]]+)[)\]]|\s(?:feat\.?|ft\.?|featuring)\s+(.+)$/i;
// "Bladee & Ecco2K", "Cynthoni, Sewerslvt", "Skrillex x Fred again..", "A / B"
const JOINT = /\s*[,;]\s*|\s+(?:&|\/|\+|x|×|and|with|vs\.?)\s+/i;

const knowledge = new Map<string, boolean>();

/** Which names MusicBrainz knows as artists, or null while it can't be asked. */
async function known(names: string[]): Promise<Set<string> | null> {
  if (!mbdb.available()) return null;
  const ask = names.filter((n) => !knowledge.has(norm(n)));
  if (ask.length) {
    try {
      const found = await mbdb.knownArtists(ask);
      if (knowledge.size >= 20_000) knowledge.clear();
      for (const n of ask) knowledge.set(norm(n), found.has(n));
    } catch (e) {
      if (mbdb.isConnectionError(e)) mbdb.pause(e);
      else {
        console.error("billing:", e);
        Sentry.captureException(e);
      }
      return null;
    }
  }
  return new Set(names.filter((n) => knowledge.get(norm(n))));
}

// "Tyler, The Creator" and "Simon & Garfunkel" are one artist; only split when each part is a known artist and the whole isn't
async function apart(name: string): Promise<string[]> {
  const parts = name
    .split(JOINT)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 2) return [name];
  const k = await known([name, ...parts]);
  return k && !k.has(name) && parts.every((p) => k.has(p)) ? parts : [name];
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
