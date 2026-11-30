// lotus (github.com/katelyynn/lotus, GPL-3.0): downloaded, never bundled
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { isObject, now } from "../util";

const RAW = "https://raw.githubusercontent.com/katelyynn";
const FILES = {
  artist: `${RAW}/lotus/main/artist.json`,
  albumTrack: `${RAW}/lotus/main/album_track.json`,
  combined: `${RAW}/lotus/main/combined_artists.json`,
  redirects: `${RAW}/lotus/main/redirects.json`,
  mbArtists: `${RAW}/oracle/main/artists.json`,
  mbAlbums: `${RAW}/oracle/main/albums.json`,
} as const;
type Source = keyof typeof FILES;
export const SOURCES = Object.keys(FILES) as Source[];
/** Unchecked contents of each file, and when the last full refresh started. */
export type Raw = Record<Source, unknown> & { at: number };

const CACHE = `${process.env.DATA_DIR || "data"}/corrections.json`;

let cached: { stamp: string; raw: Raw | null } | undefined;

export async function readSaved(): Promise<Raw | null> {
  let stamp: string;
  try {
    const info = await stat(CACHE);
    stamp = `${info.mtimeMs}:${info.size}`;
  } catch {
    cached = undefined;
    return null;
  }
  if (cached?.stamp === stamp) return cached.raw;
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(CACHE, "utf8"));
  } catch {
    cached = { stamp, raw: null };
    return null;
  }
  const raw: Raw | null = isObject(parsed)
    ? {
        artist: parsed.artist,
        albumTrack: parsed.albumTrack,
        combined: parsed.combined,
        redirects: parsed.redirects,
        mbArtists: parsed.mbArtists,
        mbAlbums: parsed.mbAlbums,
        at: Number(parsed.at),
      }
    : null;
  cached = { stamp, raw };
  return raw;
}

export function save(raw: Raw): void {
  mkdirSync(dirname(CACHE), { recursive: true });
  const temp = `${CACHE}.${crypto.randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(raw));
    renameSync(temp, CACHE);
  } finally {
    rmSync(temp, { force: true });
    cached = undefined;
  }
}

async function fetchObject(url: string): Promise<Record<string, unknown>> {
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > 5_000_000) throw new Error(`${url}: unexpectedly large`);
  const json: unknown = JSON.parse(text);
  if (!isObject(json)) throw new Error(`${url}: not a JSON object`);
  return json;
}

export async function download(previous: Raw | null, onError: (source: Source, error: unknown) => void): Promise<Raw> {
  const at = now();
  const results = await Promise.allSettled(SOURCES.map((source) => fetchObject(FILES[source])));
  const raw = { ...previous, at } as Raw;
  let fetched = false;
  for (const [index, source] of SOURCES.entries()) {
    const result = results[index];
    if (result.status === "fulfilled") {
      raw[source] = result.value;
      fetched = true;
    } else {
      raw[source] = previous?.[source];
      raw.at = previous?.at ?? 0;
      onError(source, result.reason);
    }
  }
  if (!fetched) {
    if (previous) return previous;
    throw new Error("No correction sources available");
  }
  return raw;
}
