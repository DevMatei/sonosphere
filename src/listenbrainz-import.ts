import { IMPORT_MAX, type ImportRow } from "../shared/imports";
import { locale, t } from "./i18n";

type ListenBrainzExport = {
  username: string | null;
  listens: ImportRow[];
  feedback: ImportRow[];
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max = 512) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const mbidOf = (v: unknown) => {
  const s = str(v, 36).toLowerCase();
  return UUID.test(s) ? s : undefined;
};
const stamp = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
};

function* lines(text: string): Generator<unknown> {
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf("\n", start);
    const line = text.slice(start, newline === -1 ? text.length : newline).trim();
    start = newline === -1 ? text.length : newline + 1;
    if (!line.startsWith("{")) continue;
    try {
      yield JSON.parse(line);
    } catch {
      // One broken line must not cost the rest of an export.
    }
  }
}

function listen(v: unknown): ImportRow | null {
  if (!isObj(v)) return null;
  const meta = isObj(v.track_metadata) ? v.track_metadata : {};
  const info = isObj(meta.additional_info) ? meta.additional_info : {};
  const mapping = isObj(meta.mbid_mapping) ? meta.mbid_mapping : isObj(v.mbid_mapping) ? v.mbid_mapping : {};
  const artist = str(meta.artist_name);
  const track = str(meta.track_name);
  if (!artist || !track) return null;
  const recordingMbid = mbidOf(mapping.recording_mbid) ?? mbidOf(info.recording_mbid);
  const timestamp = stamp(v.listened_at) ?? stamp(v.inserted_at);
  return {
    artist,
    track,
    album: str(meta.release_name),
    ...(timestamp ? { timestamp } : {}),
    ...(recordingMbid ? { recordingMbid } : {}),
  };
}

function feedback(v: unknown): ImportRow | null {
  if (!isObj(v)) return null;
  const recordingMbid = mbidOf(v.recording_mbid);
  if (!recordingMbid) return null;
  const score = Number(v.score);
  if (score !== 1 && score !== -1) return null;
  const created = stamp(v.created);
  return {
    artist: "",
    track: "",
    album: "",
    recordingMbid,
    score,
    ...(created ? { timestamp: created } : {}),
  };
}

export async function parseListenBrainzExport(
  entries: Pick<File, "name" | "text">[]
): Promise<ListenBrainzExport | null> {
  const files = new Map(entries.map((entry) => [entry.name, entry]));
  const listens: ImportRow[] = [];
  const feedbackRows: ImportRow[] = [];
  let found = false;
  // Month files sort chronologically, and feedback is kept apart so MBIDs are saved before loves are resolved.
  for (const [name, file] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    const isFeedback = name === "feedback.jsonl";
    if (!isFeedback && !/^listens\/.+\.jsonl$/.test(name)) continue;
    found = true;
    const parseRow = isFeedback ? feedback : listen;
    const rows = isFeedback ? feedbackRows : listens;
    for (const row of lines(await file.text())) {
      const parsed = parseRow(row);
      if (!parsed) continue;
      if (listens.length + feedbackRows.length === IMPORT_MAX) {
        throw new Error(t("player.lbTooBig", { max: IMPORT_MAX.toLocaleString(locale()) }));
      }
      rows.push(parsed);
    }
  }
  if (!found) return null;
  if (!listens.length && !feedbackRows.length) throw new Error(t("player.lbEmpty"));
  // Feedback only names a recording, so borrow the names from the listens that carried the same MBID for the preview.
  const byMbid = new Map<string, ImportRow>();
  for (const l of listens) if (l.recordingMbid && !byMbid.has(l.recordingMbid)) byMbid.set(l.recordingMbid, l);
  for (const f of feedbackRows) {
    const source = f.recordingMbid && byMbid.get(f.recordingMbid);
    if (source) {
      f.artist = source.artist;
      f.track = source.track;
      f.album = source.album;
    }
  }
  let username: string | null = null;
  const userText = await files.get("user.json")?.text();
  try {
    const user: unknown = JSON.parse(userText ?? "");
    if (isObj(user) && typeof user.username === "string") username = str(user.username, 64) || null;
  } catch {
    // The name is only used as a label; an absent or broken user.json is harmless.
  }
  return { username, listens, feedback: feedbackRows };
}
