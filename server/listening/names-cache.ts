import type { TrackNames } from "../catalog/repo";

const TTL = 60_000;
const MAX = 5000;
const saved = new Map<string, { names: TrackNames; at: number }>();
let version = 0;

export const namesVersion = () => version;

export function readNames(key: string): TrackNames | null {
  const hit = saved.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > TTL) {
    saved.delete(key);
    return null;
  }
  return hit.names;
}

export function writeNames(key: string, names: TrackNames): void {
  if (saved.size >= MAX) {
    const oldest = saved.keys().next();
    if (!oldest.done) saved.delete(oldest.value);
  }
  saved.set(key, { names, at: Date.now() });
}

/** Correction rules change what names() returns, so their reload drops everything cached under the old rules. */
export function clearNamesCache(): void {
  saved.clear();
  version++;
}
