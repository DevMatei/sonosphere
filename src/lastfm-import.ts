import { IMPORT_CHUNK, IMPORT_MAX, type ImportState } from "../shared/imports";
import { api, num } from "./lib";
import { t } from "./i18n";

export type LastfmKind = "both" | "scrobbles" | "loved";
export const CANCEL_LASTFM_DOWNLOAD = Symbol("cancel Last.fm download");
type Row = { artist: string; track: string; album: string; timestamp?: number };
type Text = string | { "#text"?: string; name?: string };
type Track = {
  artist?: Text;
  name?: string;
  album?: Text;
  date?: { uts?: string };
  "@attr"?: { nowplaying?: string };
};
type History = {
  track?: Track | Track[];
  "@attr"?: { page?: string; total?: string; totalPages?: string; perPage?: string };
};
type Reply = { recenttracks?: History; lovedtracks?: History; error?: number; message?: string };

const DOCUMENTED_PAGE_SIZE = 200;
const RECENT_PAGE_SIZE = 1000;
// Public Last.fm API keys for requests made directly from the browser.
const API_KEYS = ["6bcce5a46987bb93e7875b3142a74769", "308ad08f8211e5cbcd7cb886eb95a2db"] as const;
const stringOf = (text?: Text) => (typeof text === "string" ? text : (text?.["#text"] ?? text?.name ?? "")).trim();
const skip: Row = { artist: "", track: "", album: "" };

function rowsOf(history: History, to: number) {
  const tracks = history.track ? (Array.isArray(history.track) ? history.track : [history.track]) : [];
  return tracks
    .filter((track) => track["@attr"]?.nowplaying !== "true")
    .map((track): Row => {
      const artist = stringOf(track.artist);
      const title = stringOf(track.name);
      const timestamp = Number(track.date?.uts);
      // Preserve the reported row count even if Last.fm sends an incomplete record.
      if (!artist || !title || !Number.isSafeInteger(timestamp) || timestamp <= 0 || timestamp > to) return skip;
      return { artist, track: title, album: stringOf(track.album), timestamp };
    });
}

export async function importLastfm(
  user: string,
  kind: LastfmKind,
  signal: AbortSignal,
  progress: (done: number, total: number) => void
): Promise<ImportState> {
  const to = Math.floor(Date.now() / 1000);
  const loved = kind === "loved";
  const method = loved ? "user.getlovedtracks" : "user.getrecenttracks";
  let key = 0;
  let limit = loved ? DOCUMENTED_PAGE_SIZE : RECENT_PAGE_SIZE;
  const read = async (page: number, lifetime = signal): Promise<History> => {
    lifetime.throwIfAborted();
    const q = new URLSearchParams({ method, user, format: "json", page: String(page), limit: String(limit) });
    if (!loved) q.set("to", String(to));
    q.set("api_key", API_KEYS[key]!);
    const request = new AbortController();
    const abort = () => request.abort();
    const timer = setTimeout(abort, 20_000);
    lifetime.addEventListener("abort", abort, { once: true });
    const response = await fetch(`https://ws.audioscrobbler.com/2.0/?${q}`, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: request.signal,
    }).catch(() => {
      clearTimeout(timer);
      lifetime.removeEventListener("abort", abort);
      lifetime.throwIfAborted();
      throw new Error(t("player.lastfmUnreachable"));
    });
    const body = (await response.json().catch(() => null)) as Reply | null;
    clearTimeout(timer);
    lifetime.removeEventListener("abort", abort);
    lifetime.throwIfAborted();
    const error = Number(body?.error);
    if (response.status === 429 || error === 29) throw new Error(t("player.lastfmRateLimited"));
    // Rotate only for an invalid credential, never to get around a rate limit.
    if (error === 10 && key + 1 < API_KEYS.length) {
      key++;
      return read(page, lifetime);
    }
    if (
      page === 1 &&
      limit > DOCUMENTED_PAGE_SIZE &&
      (response.status === 400 || error === 6) &&
      /\blimit\b/i.test(body?.message ?? "")
    ) {
      limit = DOCUMENTED_PAGE_SIZE;
      return read(page, lifetime);
    }
    if (error === 6) throw new Error(t("player.lastfmNoUser"));
    if (error === 17) throw new Error(t("player.lastfmPrivate"));
    const history = loved ? body?.lovedtracks : body?.recenttracks;
    if (!response.ok || error || !history) throw new Error(t("player.lastfmFailed"));
    if (Number(history["@attr"]?.page) !== page && Number(history["@attr"]?.total) !== 0)
      throw new Error(t("player.lastfmUnexpected"));
    return history;
  };

  const first = await read(1);
  const reportedSize = Number(first["@attr"]?.perPage);
  // Keep the same page boundaries if Last.fm quietly clamps the first response.
  if (Number.isInteger(reportedSize) && reportedSize > 0 && reportedSize < limit) limit = reportedSize;
  const total = Number(first["@attr"]?.total);
  const pages = Number(first["@attr"]?.totalPages);
  if (total === 0) throw new Error(t("player.lastfmEmpty"));
  if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(pages) || pages < 1)
    throw new Error(t("player.lastfmNoSize"));
  if (total > IMPORT_MAX) throw new Error(t("player.historyTooBig", { max: num(IMPORT_MAX) }));

  signal.throwIfAborted();
  const { job } = await api<ImportState>("/import", {
    body: { kind: loved ? "loved" : "scrobbles", total, lastfmUser: user, thenLoved: kind === "both" },
  });
  if (!job) throw new Error(t("player.uploadFailed"));

  let done = 0;
  let chunk = 0;
  const buffered: Row[] = [];
  const transfer = new AbortController();
  const stop = () => transfer.abort(signal.reason);
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  let uploading: Promise<unknown> | undefined;
  try {
    for (let page = 1; page <= pages && done < total; page++) {
      transfer.signal.throwIfAborted();
      const history = page === 1 ? first : await read(page, transfer.signal);
      const pageSize = Number(history["@attr"]?.perPage);
      if (page > 1 && pageSize && pageSize !== limit) throw new Error(t("player.lastfmPageSize"));
      const next = rowsOf(history, to);
      if (!next.length || done + next.length > total) throw new Error(t("player.lastfmChanged"));
      buffered.push(...next);
      done += next.length;
      progress(done, total);
      while (buffered.length >= IMPORT_CHUNK || (done === total && buffered.length)) {
        // Download the next page during this upload, but keep only one ready chunk waiting.
        await uploading;
        transfer.signal.throwIfAborted();
        uploading = api(`/import/${job.id}/chunk`, {
          body: { n: chunk++, rows: buffered.splice(0, IMPORT_CHUNK) },
          signal: transfer.signal,
        });
        void uploading.catch((error) => transfer.abort(error));
      }
    }
    if (done !== total || buffered.length) throw new Error(t("player.lastfmChanged"));
    await uploading;
    transfer.signal.throwIfAborted();
    return await api<ImportState>(`/import/${job.id}/start`, { body: {} });
  } catch (error) {
    transfer.abort(error);
    await uploading?.catch(() => {});
    if (signal.reason === CANCEL_LASTFM_DOWNLOAD) {
      const current = await api<ImportState>("/import").catch(() => null);
      if (current?.job?.id === job.id && current.job.status === "uploading")
        await api(`/import/${job.id}`, { method: "DELETE" }).catch(() => {});
    }
    throw error;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}
