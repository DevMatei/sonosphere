import type { Locale } from "./i18n/core";
import type { ImportKind, ImportRow } from "./imports";

export const IMPORT_WORKER_PATH = "/assets/import-worker.js";
export const SPOTIFY_MIN_SECONDS = 30;
export const CSV_OFFSET = /^[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00)$/;
export const CSV_PREVIEW_COLUMNS = 100;

export type CsvMapping = { artist: number; track: number; album: number; timestamp: number };
export type CsvOptions = { header: boolean; mapping: CsvMapping; offset: string };
export type CsvPreview = {
  options: CsvOptions;
  columnCount: number;
  rawSample: string[][];
  missingNames: number;
  mappingValid: boolean;
};

export type ImportDates = { earliest?: number; latest?: number; missing: number; outside: number };

export type ImportPreview = {
  kind: Exclude<ImportKind, "lastfm">;
  total: number;
  sample: ImportRow[];
  username?: string | null;
  spotify?: true;
  dates?: ImportDates;
  csv?: CsvPreview;
};

export type ImportWorkerRequest = { file: Blob; name: string; locale: Locale; csv?: CsvOptions } | { chunk: number };
export type ImportWorkerReply = { preview: ImportPreview } | { rows: ImportRow[] } | { error: string };
