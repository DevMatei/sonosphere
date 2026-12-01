import {
  CSV_OFFSET,
  CSV_PREVIEW_COLUMNS,
  SPOTIFY_MIN_SECONDS,
  type CsvOptions,
  type CsvPreview,
} from "../shared/import-worker";
import { IMPORT_MAX, type ImportKind, type ImportRow } from "../shared/imports";
import { locale, t } from "./i18n";
import { MAX_IMPORT_FILE_BYTES, openImportZip } from "./import-zip";
import { parseListenBrainzExport } from "./listenbrainz-import";

export type ImportFile = {
  kind: Exclude<ImportKind, "lastfm">;
  rows: ImportRow[];
  username?: string | null;
  spotify?: true;
  csv?: CsvPreview;
};

function* parseCsv(text: string): Generator<string[], void> {
  let row: string[] = [];
  let cell = "";
  let start = 0;
  let quoted = false;
  const endCell = (end: number) => {
    row.push(cell + text.slice(start, end));
    cell = "";
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      const escaped = quoted && text[i + 1] === '"';
      cell += text.slice(start, escaped ? i + 1 : i);
      if (escaped) i++;
      else quoted = !quoted;
      start = i + 1;
    } else if (!quoted && (ch === "," || ch === "\n" || ch === "\r")) {
      endCell(i);
      if (ch !== ",") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        if (row.some((c) => c.trim())) yield row;
        row = [];
      }
      start = i + 1;
    }
  }
  if (quoted) throw new Error(t("player.importInvalidCsv"));
  endCell(text.length);
  if (row.some((c) => c.trim())) yield row;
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
function* jsonRows(j: unknown): Generator<unknown> {
  if (Array.isArray(j)) {
    for (const x of j) {
      const nested = Array.isArray(x) || get(x, "recenttracks") || get(x, "lovedtracks") || isObj(get(x, "track"));
      if (nested) yield* jsonRows(x);
      else yield x;
    }
    return;
  }
  if (!isObj(j)) return;
  yield* jsonRows(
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

function importLimit() {
  return new Error(t("player.historyTooBig", { max: IMPORT_MAX.toLocaleString(locale()) }));
}

const CSV_FIELDS = {
  artist: ["artist", "artist_name", "artistname"],
  track: ["track", "title", "name", "track_name", "trackname"],
  album: ["album", "album_name", "albumname"],
  timestamp: ["timestamp", "date", "played_at", "playedat", "uts", "time"],
};

function csvTimestamp(raw: string, offset: string) {
  const value = raw.trim();
  if (!value) return undefined;
  if (/^[+-]?\d+(?:\.\d+)?$/.test(value)) return toStamp(value);
  const iso =
    /^(\d{4}-\d\d-\d\d)(?:[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(\.\d{1,3})?)?(Z|[+-]\d\d:?\d\d)?)?$/i.exec(value);
  if (!iso) {
    if (/^\d{4}-\d\d-\d\d/.test(value) || !/[a-z]{3}/i.test(value)) return undefined;
    const hasZone = /(?:GMT|UTC|[+-]\d{4}|[+-]\d\d:\d\d|\b[ECMP][SD]T)\b/i.test(value);
    return toStamp(hasZone ? value : `${value} GMT${offset}`);
  }
  const [, date, hours = "00", minutes = "00", seconds = "00", fraction = "", zone] = iso;
  const utc = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(utc) || new Date(utc).toISOString().slice(0, 10) !== date) return undefined;
  return toStamp(`${date}T${hours}:${minutes}:${seconds}${fraction}${zone ?? offset}`);
}

function csvImport(body: string, kind: ImportFile["kind"], options?: CsvOptions): ImportFile {
  const records = parseCsv(body);
  const first = records.next().value;
  if (!first) throw new Error(t("player.fileNothingFound"));
  const names = first.map((value) => value.trim().toLowerCase());
  const column = (field: keyof typeof CSV_FIELDS) => {
    for (const alias of CSV_FIELDS[field]) {
      const index = names.lastIndexOf(alias);
      if (index >= 0) return index;
    }
    return -1;
  };
  const header = column("artist") >= 0 || (column("track") >= 0 && column("timestamp") >= 0);
  const settings = options ?? {
    header,
    mapping: header
      ? { artist: column("artist"), track: column("track"), album: column("album"), timestamp: column("timestamp") }
      : { artist: 0, album: 1, track: 2, timestamp: 3 },
    offset: "+00:00",
  };
  const { mapping, offset } = settings;
  let width = first.length;
  let missingNames = 0;
  const rows: ImportRow[] = [];
  const rawSample: string[][] = [first];
  const selected = Object.values(mapping).filter((index) => index !== -1);
  const distinct = new Set(selected).size === selected.length;
  const mappingValid = mapping.artist >= 0 && mapping.track >= 0 && distinct;
  const offsetValid = CSV_OFFSET.test(offset);
  const add = (row: string[]) => {
    width = Math.max(width, row.length);
    if (!mappingValid || !offsetValid) return;
    const artist = text(row[mapping.artist]);
    const track = text(row[mapping.track]);
    if (!artist || !track) {
      missingNames++;
      return;
    }
    if (rows.length === IMPORT_MAX) throw importLimit();
    rows.push({
      artist,
      track,
      album: text(row[mapping.album]),
      timestamp: csvTimestamp(row[mapping.timestamp] ?? "", offset),
    });
  };
  if (!settings.header) add(first);
  for (const row of records) {
    if (rawSample.length < 4) rawSample.push(row);
    add(row);
  }
  const columnsValid = [mapping.artist, mapping.track].every((index) => Number.isInteger(index) && index < width);
  return {
    kind,
    rows,
    csv: {
      options: settings,
      columnCount: width,
      rawSample: rawSample.map((row) => row.slice(0, CSV_PREVIEW_COLUMNS).map((cell) => cell.slice(0, 120))),
      missingNames,
      mappingValid: mappingValid && offsetValid && columnsValid,
    },
  };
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

function jsonImportRows(json: unknown): ImportRow[] {
  const rows: ImportRow[] = [];
  for (const r of jsonRows(json)) {
    if (!isObj(r) || get(r["@attr"], "nowplaying") === "true") continue;
    const artist = text(r.artist ?? r.artistName);
    const track = text(r.track ?? r.title ?? r.name ?? r.trackName);
    if (!artist || !track) continue;
    if (rows.length === IMPORT_MAX) throw importLimit();
    const album = text(r.album ?? r.albumName);
    const timestamp = toStamp(rawTime(r));
    rows.push({ artist, track, album, timestamp });
  }
  return rows;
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

export async function parseImportFile(file: File, csv?: CsvOptions, preview = false): Promise<ImportFile> {
  const name = file.name.toLowerCase();
  if (name.endsWith(".zip")) return parseZip(file);

  const spotify = spotifyFormat(name);
  if (file.size > MAX_IMPORT_FILE_BYTES) throw new Error(t("player.importFileTooLarge"));
  let isLoved = name.includes("loved");
  let json: unknown;
  {
    const body = await file.text();
    isLoved ||= /"lovedtracks"/.test(body.slice(0, 2000));
    if (name.endsWith(".csv") || (!name.endsWith(".json") && !/^\s*[[{]/.test(body))) {
      const result = csvImport(body, isLoved ? "loved" : "scrobbles", csv);
      return preview ? result : checkedImport({ kind: result.kind, rows: result.rows });
    }
    json = parseJson(body);
  }
  if (spotify || isSpotifyHistory(json)) {
    const rows: ImportRow[] = [];
    addSpotifyRows(json, rows);
    return checkedImport({ kind: "scrobbles", spotify: true, rows });
  }

  const lovedWrapper = isObj(json) && json.tracks == null && json.scrobbles == null && Array.isArray(json.loved);
  return checkedImport({ kind: isLoved || lovedWrapper ? "loved" : "scrobbles", rows: jsonImportRows(json) });
}
