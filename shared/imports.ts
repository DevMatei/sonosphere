export type ImportKind = "scrobbles" | "loved" | "lastfm" | "listenbrainz";
export type ImportStatus = "uploading" | "queued" | "running" | "done" | "failed" | "cancelled";
export type ImportRow = {
  artist: string;
  track: string;
  album: string;
  timestamp?: number;
  recordingMbid?: string;
  score?: number;
};
export type ImportJob = {
  id: number;
  kind: ImportKind;
  status: ImportStatus;
  lastfmUser: string | null;
  phase: "scrobbles" | "loved";
  total: number;
  done: number;
  accepted: number;
  error: string | null;
  createdAt: number;
  updatedAt: number;
};
export type ImportState = { job: ImportJob | null; uploadReady?: boolean };
export type ImportRejection = { row: ImportRow; reason: string };
export type ImportReceipt = Pick<ImportJob, "id" | "kind" | "status" | "lastfmUser" | "createdAt"> & {
  source: "spotify" | null;
  added: number;
  duplicates: number | null;
  rejected: number | null;
  from: number | null;
  to: number | null;
  downloadable: number;
};
export type ImportHistory = { receipts: ImportReceipt[]; next: number | null };
export const IMPORT_MAX = 3_000_000;
export const IMPORT_CHUNK = 1_000;
export const OLDEST_SCROBBLE = 946684800;
export const SCROBBLE_FUTURE_GRACE = 3600;
