import { tr, type ErrorKey } from "../i18n";
import type { ScrobbleInput } from "../listening/service";
import type { Params } from "../../shared/i18n/core";
import type { ScrobbleResult } from "../../shared/listening";
import { clean, isObject, now, UUID } from "../util";
import { listenType, singleListenCount, submittedListens } from "./openapi";

export type SubmissionType = "single" | "import" | "playing_now";
export type Submitted = ScrobbleInput & { mbid: string | null; client: string };
export type Submission = { type: SubmissionType; listens: Submitted[] };
export type SubmissionReply = { status: "ok" };

type Options = { allowImport?: boolean; at?: number };

export class SubmissionError extends Error {
  constructor(
    public key: ErrorKey,
    public params?: Params
  ) {
    super(tr("en", `errors.${key}`, params));
  }
}

const invalid = (key: ErrorKey, params?: Params): never => {
  throw new SubmissionError(key, params);
};

const str = (v: unknown, max = 255) => (typeof v === "string" ? clean(v, max) : "");
const uuid = (v: unknown) => {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  return UUID.test(s) ? s : null;
};

const OLDEST = 946684800;
const MSID = "5050c000-0000-4000-8000-";
const mbidOf = (v: unknown) => {
  const s = uuid(v);
  return s?.startsWith(MSID) ? null : s;
};

function submitted(l: unknown, type: SubmissionType, at: number): Submitted {
  if (!isObject(l)) return invalid("eachListenShouldJsonObject");
  const m = l.track_metadata;
  if (!isObject(m)) return invalid("missingTrackMetadata");
  const info = isObject(m.additional_info) ? m.additional_info : {};
  // A shared credit counts for its first artist when the client lists the credited artists separately.
  const names = Array.isArray(info.artist_names) ? info.artist_names : [];
  const credited = names.length > 1 ? str(names[0]) : "";
  const artist = credited || str(m.artist_name);
  // The first id belongs to the first name only when there is one id per credited artist.
  const ids = Array.isArray(info.artist_mbids) ? info.artist_mbids : [];
  const artistMbid = ids.length === Math.max(names.length, 1) ? mbidOf(ids[0]) : null;
  const track = str(m.track_name);
  if (!artist) invalid("missingArtistName");
  if (!track) invalid("missingTrackName");
  let timestamp: number | undefined;
  if (type === "playing_now") {
    if (l.listened_at !== undefined) invalid("playingNowWithListenedAt");
  } else {
    timestamp = Number(l.listened_at);
    if (!Number.isInteger(timestamp)) invalid("listenedAtNotInteger");
    if (timestamp < OLDEST) invalid("listenedAtTooLow");
    if (timestamp > at + 3600) invalid("listenedAtTooHigh");
  }
  const ms = Number(info.duration_ms);
  const secs = Number(info.duration);
  return {
    artist,
    track,
    album: str(m.release_name),
    timestamp,
    duration: ms > 0 ? Math.round(ms / 1000) : secs > 0 ? Math.round(secs) : 0,
    artistMbid,
    mbid: mbidOf(info.recording_mbid),
    client: str(info.submission_client, 16) || str(info.media_player, 16) || "ListenBrainz",
  };
}

export function parseSubmission(value: unknown, options: Options = {}): Submission {
  if (!isObject(value)) return invalid("invalidJsonDocumentSubmitted");
  const type = String(value.listen_type ?? "");
  if (!listenType.enum.includes(type) || (options.allowImport === false && type === "import"))
    invalid("invalidListenType");
  const payload = Array.isArray(value.payload) ? value.payload : invalid("missingPayload");
  if (payload.length < submittedListens.minItems) invalid("noListens");
  if (type !== "import" && payload.length !== singleListenCount) invalid("tooManyListensForType", { type });
  if (payload.length > submittedListens.maxItems) invalid("tooManyListens", { max: submittedListens.maxItems });
  return {
    type: type as SubmissionType,
    listens: payload.map((l) => submitted(l, type as SubmissionType, options.at ?? now())),
  };
}

export function parseSubmissionJson(json: string, options: Options = {}): Submission {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return invalid("cannotParseJsonDocument");
  }
  return parseSubmission(value, options);
}

export async function readSubmission(req: Request, options: Options = {}): Promise<Submission> {
  let value: unknown;
  try {
    value = await req.json();
  } catch {
    return invalid("cannotParseJsonDocument");
  }
  return parseSubmission(value, options);
}

export type SubmissionStore = {
  setNowPlaying: (userId: number, input: ScrobbleInput) => Promise<{ trackId: number } | null>;
  scrobbleMany: (userId: number, inputs: ScrobbleInput[], source: string) => Promise<ScrobbleResult[]>;
  saveRecordingMbids: (pairs: { mbid: string; trackId: number }[]) => Promise<void>;
};

/** Durable storage for a relay submission between upstream acceptance and the local write. */
export type RelayMirrorStore = {
  queue: (userId: number, submission: Submission) => Promise<number>;
  accept: (id: number) => Promise<void>;
  drop: (id: number) => Promise<void>;
};

export async function writeSubmission(
  userId: number,
  submission: Submission,
  source: string,
  store: SubmissionStore
): Promise<void> {
  if (submission.type === "playing_now") {
    const [listen] = submission.listens as [Submitted];
    const ref = await store.setNowPlaying(userId, listen);
    if (ref && listen.mbid) await store.saveRecordingMbids([{ mbid: listen.mbid, trackId: ref.trackId }]);
    return;
  }
  const results = await store.scrobbleMany(userId, submission.listens, source);
  const pairs: { mbid: string; trackId: number }[] = [];
  for (const [i, result] of results.entries()) {
    const mbid = submission.listens[i]!.mbid;
    if (result.accepted && mbid) pairs.push({ mbid, trackId: result.trackId });
  }
  await store.saveRecordingMbids(pairs);
}

export async function submitLocally(userId: number, req: Request, store: SubmissionStore): Promise<SubmissionReply> {
  const submission = await readSubmission(req);
  await writeSubmission(userId, submission, "lb:" + submission.listens[0]!.client, store);
  return { status: "ok" };
}
