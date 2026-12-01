// A per-user link that stands in for Last.fm's API: calls are passed to Last.fm byte for byte, so the
// player's own key and signature stay valid, and what Last.fm accepts is copied into the user's listening.
// ListenBrainz submissions use the fixed proxy below instead.
import * as Sentry from "@sentry/bun";
import { findTrack } from "../catalog/repo";
import { HttpError, ipOf, readCapped, throttle } from "../http";
import { setLoved } from "../listening/repo";
import { resolve, scrobbleMany, setNowPlaying } from "../listening/service";
import { appIdByKey } from "../apps/repo";
import { proxyValidateToken, relayError, relayJson, relayPreflight, submitRelayListen } from "../listenbrainz/relay";
import { relayMirrorStore } from "../listenbrainz/mirrors";
import { submissionStore } from "../listenbrainz/store";
import { parseSubmissionJson, SubmissionError, type Submission } from "../listenbrainz/submissions";
import { sessionUserStatus } from "./repo";
import { throttled } from "./routes";
import { failed, paramsOf } from "./wire";
import { scrobbleInputs, type Params } from "./service";
import { logger } from "../../shared/log";

const log = logger("compat");

const LASTFM = "https://ws.audioscrobbler.com/2.0/";
const MAX_BODY = 64 * 1024;
const MAX_MIRROR_REPLY = 256 * 1024;
const TIME_LIMIT_MS = 15_000;
const MIRRORED_METHODS = new Set(["track.scrobble", "track.updatenowplaying", "track.love", "track.unlove"]);

let appId: number | null = null;

async function userOf(token: string): Promise<number | null> {
  appId ??= await appIdByKey("relay");
  if (!appId || !token) return null;
  const row = await sessionUserStatus(token, appId);
  if (!row || row.banned) return null;
  return row.id;
}

async function accepted(res: Response) {
  if (!res.ok || Number(res.headers.get("content-length")) > MAX_MIRROR_REPLY) return false;
  const reader = res.clone().body?.getReader();
  if (!reader) return true;
  const decoder = new TextDecoder();
  let size = 0;
  let body = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_MIRROR_REPLY) {
        void reader.cancel().catch(() => {});
        return false;
      }
      body += decoder.decode(value, { stream: true });
    }
    body += decoder.decode();
    return !body.includes('status="failed"') && !/^\s*\{\s*"error"/.test(body);
  } finally {
    reader.releaseLock();
  }
}

async function mirror(userId: number, p: Params): Promise<void> {
  const method = String(p.method ?? "").toLowerCase();
  const track = { artist: p.artist, track: p.track, album: p.album, duration: p.duration };
  if (method === "track.scrobble") {
    const inputs = scrobbleInputs(p);
    if (inputs.length) await scrobbleMany(userId, inputs, "relay");
  } else if (method === "track.updatenowplaying") {
    await setNowPlaying(userId, track);
  } else if (method === "track.love") {
    const ref = await resolve(track);
    if (ref) await setLoved(userId, ref.trackId, true);
  } else if (method === "track.unlove") {
    const found = await findTrack(String(p.artist ?? ""), String(p.track ?? ""));
    if (found) await setLoved(userId, found.id, false);
  }
}

const MIRROR_WORKERS = 2;
const MIRROR_QUEUE_MAX = 100;
const mirrorJobs: (() => Promise<void>)[] = [];
const mirrorWaiters: (() => void)[] = [];
let mirrorActive = 0;

function reportMirror(userId: number, method: unknown) {
  return (error: unknown) => {
    log.error("could not mirror relayed scrobble", { userId, method, error });
    Sentry.captureException(error);
  };
}

function drainMirrors() {
  while (mirrorActive < MIRROR_WORKERS && mirrorJobs.length) {
    const job = mirrorJobs.shift()!;
    mirrorActive++;
    void job().finally(() => {
      mirrorActive--;
      drainMirrors();
    });
    if (mirrorJobs.length < MIRROR_QUEUE_MAX && mirrorWaiters.length) mirrorWaiters.shift()!();
  }
}

// Full queues wait for a worker, so a replayed backlog cannot keep every relay request writing at once.
async function queueMirror(userId: number, p: Params): Promise<void> {
  if (mirrorJobs.length >= MIRROR_QUEUE_MAX) {
    await new Promise<void>((resolve) => mirrorWaiters.push(resolve));
  }
  mirrorJobs.push(() => mirror(userId, p).catch(reportMirror(userId, p.method)));
  drainMirrors();
}

async function outboundLimited(req: Request, userId: number): Promise<Response | null> {
  const slow = await throttled(`compat:${ipOf(req)}`, true);
  if (slow) {
    const headers = new Headers();
    const retry = slow.headers.get("retry-after");
    if (retry) headers.set("Retry-After", retry);
    return relayError(429, "tooManyRequestsTryAgain", undefined, headers);
  }
  try {
    await throttle(`relay-lb:${userId}`, 1, 1, "tooManyRequestsTryAgain");
  } catch (e) {
    if (!(e instanceof HttpError)) throw e;
    return relayError(
      429,
      "tooManyRequestsTryAgain",
      undefined,
      new Headers({ "Retry-After": String(e.retryAfter ?? 1) })
    );
  }
  return null;
}

async function handleListenBrainzRelay(
  req: Request,
  url: URL,
  token: string,
  endpoint: "submit-listens" | "validate-token"
): Promise<Response> {
  const userId = await userOf(token);
  if (!userId) return relayError(401, "invalidAuthorizationToken");
  const authorization = req.headers.get("authorization");
  if (endpoint === "submit-listens") {
    if (req.method !== "POST") {
      const response = relayJson(405, { code: 405, error: "Method not allowed" });
      response.headers.set("Allow", "POST");
      return response;
    }
    if (!authorization?.trim()) return relayError(400, "needProvideAuthorizationToken");
  } else {
    if (req.method !== "GET") {
      const response = relayJson(405, { code: 405, error: "Method not allowed" });
      response.headers.set("Allow", "GET");
      return response;
    }
    if (!authorization && !url.searchParams.get("token")) return relayError(400, "needProvideAuthorizationToken");
  }
  const slow = await outboundLimited(req, userId);
  if (slow) return slow;
  if (endpoint === "validate-token") return proxyValidateToken(url.search, authorization);

  const raw = await readCapped(req, MAX_BODY).catch(() => null);
  if (!raw) return relayJson(413, { code: 413, error: "Request too large" });
  const json = new TextDecoder().decode(raw);
  let submission: Submission;
  try {
    submission = parseSubmissionJson(json, { allowImport: false });
  } catch (e) {
    if (e instanceof SubmissionError) return relayError(400, e.key, e.params);
    throw e;
  }
  return submitRelayListen(
    userId,
    submission,
    authorization!,
    json,
    submissionStore,
    fetch,
    (e) => {
      log.error("ListenBrainz relay submission failed", { userId, error: e });
      Sentry.captureException(e);
    },
    relayMirrorStore
  );
}

export async function handleRelay(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const parts = url.pathname.replace(/\/+$/, "").split("/");
  const token = parts[2] ?? "";
  if (parts[3] === "1" && (parts[4] === "submit-listens" || parts[4] === "validate-token") && parts.length === 5) {
    if (req.method === "OPTIONS") return relayPreflight();
    return handleListenBrainzRelay(req, url, token, parts[4]);
  }
  const type = req.headers.get("content-type");
  const empty = new Uint8Array();
  const raw = req.method === "POST" ? await readCapped(req, MAX_BODY).catch(() => empty) : empty;
  const body = raw ? new TextDecoder().decode(raw) : "";
  const p = paramsOf(url, body, type);
  const json = p.format === "json";

  if (!raw) return failed(json, 6, "Request too large", 413);
  const slow = await throttled(`compat:${ipOf(req)}`, json);
  if (slow) return slow;
  const userId = await userOf(token);
  if (!userId) return failed(json, 9, "Invalid relay link - create a new one in your Sonosphere settings", 403);
  const busy = await throttled(`relay:${userId}`, json);
  if (busy) return busy;

  let res: Response;
  let shouldMirror = false;
  try {
    res = await fetch(LASTFM + url.search, {
      method: req.method === "POST" ? "POST" : "GET",
      headers: {
        ...(type ? { "Content-Type": type } : {}),
        "User-Agent": req.headers.get("user-agent") || "Sonosphere scrobble relay",
      },
      body: req.method === "POST" ? body : undefined,
      redirect: "error",
      signal: AbortSignal.any([req.signal, AbortSignal.timeout(TIME_LIMIT_MS)]),
    });
    if (MIRRORED_METHODS.has(String(p.method ?? "").toLowerCase())) shouldMirror = await accepted(res);
  } catch {
    return failed(json, 16, "Last.fm could not be reached. Please try again", 503);
  }

  if (shouldMirror) await queueMirror(userId, p);
  return new Response(res.body, {
    status: res.status,
    headers: {
      "Content-Type": res.headers.get("content-type") || "text/xml; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    },
  });
}
