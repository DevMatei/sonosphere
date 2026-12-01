import { tr, type ErrorKey } from "../i18n";
import type { Params } from "../../shared/i18n/core";
import { isObject } from "../util";
import { type RelayMirrorStore, type Submission, type SubmissionStore, writeSubmission } from "./submissions";

export const LISTENBRAINZ_SUBMIT_URL = "https://api.listenbrainz.org/1/submit-listens";
export const LISTENBRAINZ_VALIDATE_URL = "https://api.listenbrainz.org/1/validate-token";
export const LISTENBRAINZ_USER_AGENT = "Sonosphere/0.1 (+https://sonosphere.fm)";
export const LISTENBRAINZ_TIMEOUT_MS = 15_000;

const FORWARDED_HEADERS = [
  "content-type",
  "retry-after",
  "www-authenticate",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "x-ratelimit-reset-in",
];

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
};

function responseHeaders(upstream?: Headers): Headers {
  const headers = new Headers({ ...CORS, "Cache-Control": "no-store" });
  if (upstream) {
    for (const name of FORWARDED_HEADERS) {
      const value = upstream.get(name);
      if (value !== null) headers.set(name, value);
    }
  }
  return headers;
}

export function relayPreflight(): Response {
  return new Response(null, { status: 204, headers: responseHeaders() });
}

export function relayJson(status: number, body: Record<string, unknown>, upstream?: Headers): Response {
  const headers = responseHeaders(upstream);
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(body), { status, headers });
}

export function relayError(status: number, key: ErrorKey, params?: Params, upstream?: Headers): Response {
  const headers = responseHeaders(upstream);
  if ((status === 502 || status === 503) && !headers.has("Retry-After")) headers.set("Retry-After", "30");
  return relayJson(status, { code: status, error: tr("en", `errors.${key}`, params) }, headers);
}

function upstreamResponse(response: Response, body: string): Response {
  const empty = response.status === 204 || response.status === 205 || response.status === 304;
  return new Response(empty ? null : body, {
    status: response.status,
    statusText: response.statusText,
    headers: responseHeaders(response.headers),
  });
}

type Upstream = { response: Response; body: string } | Response;

async function send(
  url: string,
  method: "GET" | "POST",
  authorization: string | null,
  body: string | undefined,
  fetchImpl: typeof fetch
): Promise<Upstream> {
  const headers = new Headers({ "User-Agent": LISTENBRAINZ_USER_AGENT });
  if (authorization) headers.set("Authorization", authorization);
  if (body !== undefined) headers.set("Content-Type", "application/json");
  try {
    const response = await fetchImpl(url, {
      method,
      headers,
      body,
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(LISTENBRAINZ_TIMEOUT_MS),
    });
    return { response, body: await response.text() };
  } catch {
    return relayError(503, "somethingWentWrong");
  }
}

type Forwarded = { accepted: true; response: Response } | { accepted: false; response: Response };

export async function forwardSubmission(
  authorization: string,
  json: string,
  fetchImpl: typeof fetch = fetch
): Promise<Forwarded> {
  const result = await send(LISTENBRAINZ_SUBMIT_URL, "POST", authorization, json, fetchImpl);
  if (result instanceof Response) return { accepted: false, response: result };
  if (result.response.status < 200 || result.response.status >= 300) {
    return { accepted: false, response: upstreamResponse(result.response, result.body) };
  }
  let value: unknown;
  try {
    value = JSON.parse(result.body);
  } catch {
    value = null;
  }
  if (!isObject(value) || value.status !== "ok") {
    return { accepted: false, response: relayError(502, "somethingWentWrong", undefined, result.response.headers) };
  }
  return { accepted: true, response: upstreamResponse(result.response, result.body) };
}

export async function submitRelayListen(
  userId: number,
  submission: Submission,
  authorization: string,
  json: string,
  store: SubmissionStore,
  fetchImpl: typeof fetch = fetch,
  reportError?: (error: unknown) => void,
  mirrors?: RelayMirrorStore
): Promise<Response> {
  let pending: number | null = null;
  if (mirrors) {
    try {
      pending = await mirrors.queue(userId, submission);
    } catch (e) {
      reportError?.(e);
      return relayError(503, "somethingWentWrong");
    }
  }
  const forwarded = await forwardSubmission(authorization, json, fetchImpl);
  if (!forwarded.accepted) {
    if (pending !== null) await mirrors!.drop(pending).catch((e) => reportError?.(e));
    return forwarded.response;
  }
  if (pending !== null) {
    try {
      await mirrors!.accept(pending);
      return forwarded.response;
    } catch (e) {
      reportError?.(e);
    }
  }
  try {
    await writeSubmission(userId, submission, "relay", store);
    if (pending !== null) await mirrors!.drop(pending).catch((e) => reportError?.(e));
  } catch (e) {
    reportError?.(e);
    return relayError(503, "somethingWentWrong", undefined, forwarded.response.headers);
  }
  return forwarded.response;
}

export async function proxyValidateToken(
  query: string,
  authorization: string | null,
  fetchImpl: typeof fetch = fetch
): Promise<Response> {
  const result = await send(LISTENBRAINZ_VALIDATE_URL + query, "GET", authorization, undefined, fetchImpl);
  return result instanceof Response ? result : upstreamResponse(result.response, result.body);
}
