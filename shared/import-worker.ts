import type { Locale } from "./i18n/core";
import type { ImportKind, ImportRow } from "./imports";

export const IMPORT_WORKER_PATH = "/assets/import-worker.js";
export const SPOTIFY_MIN_SECONDS = 30;

export type ImportPreview = {
  kind: Exclude<ImportKind, "lastfm">;
  total: number;
  sample: ImportRow[];
  username?: string | null;
  spotify?: true;
};

export type ImportWorkerRequest = { file: Blob; name: string; locale: Locale } | { chunk: number };
export type ImportWorkerReply = { preview: ImportPreview } | { rows: ImportRow[] } | { error: string };
