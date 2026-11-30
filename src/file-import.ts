import { SPOTIFY_MIN_SECONDS } from "../shared/import-worker";
import { IMPORT_MAX, type ImportKind, type ImportRow } from "../shared/imports";
import { locale, t } from "./i18n";
import { MAX_IMPORT_FILE_BYTES, openImportZip } from "./import-zip";
import { parseListenBrainzExport } from "./listenbrainz-import";

export type ImportFile = {
  kind: Exclude<ImportKind, "lastfm">;
  rows: ImportRow[];
  username?: string | null;
  spotify?: true;
};

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const endRow = () => {
    row.push(cell);
    cell = "";
    if (row.some((c) => c.trim())) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') {
        cell += ch;
      } else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        quoted = false;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else {
      cell += ch;
    }
  }
  if (quoted) throw new Error(t("player.importInvalidCsv"));
  endRow();
  return rows;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object";
const get = (v: unknown, k: string) => (isObj(v) ? v[k] : undefined);

function toStamp(v: unknown) {
  if (v === undefined || v === null || v === "") return undefined;
  const n = Number(v);
  if (Number.isFinite(n)) return n > 1e11 ? Math.floor(n / 1000) : Math.floor(n);
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? Math.floor(t / 1000) : undefined;
}

// Our export is a flat list; Last.fm API dumps are pages of recenttracks (arrays of arrays, or {recenttracks:{track}}).
function flatten(j: unknown): unknown[] {
  if (Array.isArray(j)) {
    return j.flatMap((x) => {
      const nested = Array.isArray(x) || get(x, "recenttracks") || get(x, "lovedtracks") || isObj(get(x, "track"));
      return nested ? flatten(x) : [x];
    });
  }
  if (!isObj(j)) return [];
  return flatten(
    j.tracks ??
      j.scrobbles ??
      j.loved ??
      get(j.recenttracks, "track") ??
      j.recenttracks ??
      get(j.lovedtracks, "track") ??
      j.lovedtracks ??
      j.track ??
      []
  );
}

const text = (v: unknown) => String((isObj(v) ? (v["#text"] ?? v.name ?? v.title) : v) ?? "").trim();

function rawTime(r: Obj) {
  if (isObj(r.date)) return r.date.uts ?? r.date["#text"];
  return r.timestamp ?? r.date ?? r.played_at ?? r.playedAt ?? r.uts ?? r.endTime;
}

function csvRows(body: string): Obj[] {
  const csv = parseCsv(body);
  if (!csv.length) return [];
  const head = csv[0].map((h) => h.trim().toLowerCase());
  const hasHead = head.includes("artist");
  const cols = hasHead ? head : ["artist", "album", "track", "timestamp"];
  return csv.slice(hasHead ? 1 : 0).map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i]])));
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body.trimStart());
  } catch {
    throw new Error(t("player.importInvalidJson"));
  }
}

function spotifyFormat(name: string) {
  const base = name.slice(name.lastIndexOf("/") + 1);
  if (/^(?:Streaming_History_Audio_[\d_-]+|endsong_\d+)\.json$/i.test(base)) return "extended";
  if (/^StreamingHistory(?:_music_)?\d+\.json$/i.test(base)) return "standard";
  return null;
}

function isSpotifyHistory(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.some((r) => isObj(r) && ("master_metadata_track_name" in r || ("endTime" in r && "msPlayed" in r)))
  );
}

function spotifyEndTime(value: unknown, extended: boolean): number {
  const format = extended ? /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/ : /^\d{4}-\d\d-\d\d \d\d:\d\d$/;
  if (typeof value !== "string" || !format.test(value)) return NaN;
  const iso = extended ? value : `${value.replace(" ", "T")}:00Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === iso.slice(0, 19) ? ms : NaN;
}

const spotifyText = (value: unknown) =>
  typeof value === "string" && !value.includes("\0") ? value.trim().slice(0, 255) : "";

function addSpotifyRows(value: unknown, rows: ImportRow[]) {
  if (!Array.isArray(value)) throw new Error(t("player.importInvalidJson"));
  for (const row of value) {
    if (!isObj(row)) continue;
    if (row.spotify_episode_uri || row.episode_name || row.episodeName || row.audiobook_title || row.audiobook_uri) {
      continue;
    }
    const extended = "ts" in row || "ms_played" in row || "master_metadata_track_name" in row;
    const ms = extended ? row.ms_played : row.msPlayed;
    if (typeof ms !== "number" || !Number.isSafeInteger(ms) || ms < SPOTIFY_MIN_SECONDS * 1000) continue;
    const artist = spotifyText(extended ? row.master_metadata_album_artist_name : row.artistName);
    const track = spotifyText(extended ? row.master_metadata_track_name : row.trackName);
    if (!artist || !track) continue;
    const album = spotifyText(extended ? row.master_metadata_album_album_name : row.albumName);
    // Spotify records the end of a stream; subtract time played to estimate the start.
    const timestamp = Math.floor((spotifyEndTime(extended ? row.ts : row.endTime, extended) - ms) / 1000);
    if (timestamp > 0) rows.push({ artist, track, album, timestamp });
  }
}

function checkedImport(result: ImportFile): ImportFile {
  const { rows, spotify } = result;
  if (!rows.length) {
    if (spotify) throw new Error(t("player.spotifyHistoryEmpty", { count: SPOTIFY_MIN_SECONDS }));
    throw new Error(t("player.fileNothingFound"));
  }
  if (rows.length > IMPORT_MAX) {
    throw new Error(
      t("player.fileTooBig", { rows: rows.length.toLocaleString(locale()), max: IMPORT_MAX.toLocaleString(locale()) })
    );
  }
  return result;
}

async function parseZip(file: File): Promise<ImportFile> {
  const entries = await openImportZip(file);
  const extended = entries.filter((entry) => spotifyFormat(entry.name) === "extended");
  const standard = entries.filter((entry) => spotifyFormat(entry.name) === "standard");
  if (extended.length || standard.length) {
    const rows: ImportRow[] = [];
    for (const entry of extended) addSpotifyRows(parseJson(await entry.text()), rows);
    // Account Data can cover the same plays at lower timestamp precision.
    if (!rows.length) {
      for (const entry of standard) addSpotifyRows(parseJson(await entry.text()), rows);
    }
    return checkedImport({ kind: "scrobbles", spotify: true, rows });
  }

  const exportData = await parseListenBrainzExport(entries);
  if (!exportData) throw new Error(t("player.importZipEmpty"));
  const { listens, feedback, username } = exportData;
  return checkedImport({ kind: "listenbrainz", rows: [...listens, ...feedback], username });
}

export async function parseImportFile(file: File): Promise<ImportFile> {
  const name = file.name.toLowerCase();
  if (name.endsWith(".zip")) return parseZip(file);

  const spotify = spotifyFormat(name);
  if (file.size > MAX_IMPORT_FILE_BYTES) throw new Error(t("player.importFileTooLarge"));
  const body = await file.text();
  const json = name.endsWith(".json") || /^\s*[[{]/.test(body) ? parseJson(body) : undefined;
  if (spotify || isSpotifyHistory(json)) {
    const rows: ImportRow[] = [];
    addSpotifyRows(json, rows);
    return checkedImport({ kind: "scrobbles", spotify: true, rows });
  }

  const lovedWrapper = isObj(json) && json.tracks == null && json.scrobbles == null && Array.isArray(json.loved);
  const isLoved = lovedWrapper || /loved/i.test(name) || /"lovedtracks"/.test(body.slice(0, 2000));
  const kind = isLoved ? "loved" : "scrobbles";
  const raw = json === undefined ? csvRows(body) : flatten(json).filter(isObj);
  const rows = raw
    .filter((r) => get(r["@attr"], "nowplaying") !== "true")
    .map((r) => ({
      artist: text(r.artist ?? r.artistName),
      track: text(r.track ?? r.title ?? r.name ?? r.trackName),
      album: text(r.album ?? r.albumName),
      timestamp: toStamp(rawTime(r)),
    }))
    .filter((r) => r.artist && r.track);
  return checkedImport({ kind, rows });
}
