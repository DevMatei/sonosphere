import { norm } from "../util";

const SUFFIX = /\s*(?:[([]([^()[\]]*)[)\]]|\s[-–—]\s+(.+))$/;
const SAME_SONG =
  /^(?:(?:feat\.?|ft\.?|featuring|with)\s.+|.*\b(?:album|single|lp|mono|stereo|original)\s+(?:version|mix)|.*\bremaster(?:ed)?\b.*|explicit|clean|(?:radio|single)\s+edit)$/i;

/** "Beat It - Single Version", "Beat It (2008 Remaster)" and "Beat It" share a key; remixes and live takes don't. */
export function songKey(title: string): string {
  let rest = title.trim();
  for (;;) {
    const m = rest.match(SUFFIX);
    const inner = m && (m[1] ?? m[2]).trim();
    if (!m || !inner || !SAME_SONG.test(inner) || m.index === 0) break;
    rest = rest.slice(0, m.index);
  }
  return norm(rest).replace(/[^\p{L}\p{N}]+/gu, "") || norm(title);
}

type Foldable = { position: number; title: string; duration: number; playcount: number; listeners: number };

/** Each song once, under the version with the most listeners, numbered by where it first appears. */
export function foldVersions<T extends Foldable>(rows: T[]): T[] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = songKey(row.title);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.values()]
    .map((group) => {
      const main = group.reduce((a, b) => (b.listeners > a.listeners ? b : a));
      return {
        ...main,
        position: Math.min(...group.map((r) => r.position)),
        duration: main.duration || (group.find((r) => r.duration)?.duration ?? 0),
        playcount: group.reduce((sum, r) => sum + r.playcount, 0),
        listeners: group.reduce((sum, r) => sum + r.listeners, 0),
      };
    })
    .toSorted((a, b) => a.position - b.position)
    .map((row, i) => ({ ...row, position: i + 1 }));
}
