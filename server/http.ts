import type { users } from "./db/schema";
import { impersonating, viewerOf } from "./auth/session";
export { tokenOf } from "./auth/session";
import { cacheAnonymousAtEdge } from "./edge-cache";
import { attempt, hits, hitWindows, rateWindows, type RateWindow } from "./kv";

import { ifNoneMatch, weakEtag } from "./etag";
import { isStaff } from "./site/roles";
import { audit } from "./site/audit";
import { requestLocale, tr, type ErrorKey } from "./i18n";
import * as Sentry from "@sentry/bun";
import type { Params } from "../shared/i18n/core";
import { compilePath, RouteIndex } from "./route-index";
import { contributionLimit, type Access } from "../shared/access";
import { memberPermission } from "../shared/access-policy";

/** The message is a key in the errors catalog, shown in the language of whoever made the request. */
export class HttpError extends Error {
  constructor(
    public status: number,
    public key: ErrorKey,
    public retryAfter = 0,
    public params?: Params
  ) {
    super(tr("en", `errors.${key}`, params));
  }
}
export const fail = (status: number, key: ErrorKey, params?: Params): never => {
  throw new HttpError(status, key, 0, params);
};
export const bad = (key: ErrorKey, params?: Params): never => fail(400, key, params);
export const missing = (key: ErrorKey): never => fail(404, key);

export type Viewer = typeof users.$inferSelect & { access?: Access };
/** A JSON request body before validation: handlers must check each field they read. */
export type Body = Record<string, unknown>;
export type Ctx = {
  req: Request;
  url: URL;
  q: URLSearchParams;
  user: Viewer | null;
  actor: Viewer | null;
  body: Body;
  params: string[];
  headers: Headers;
};
type Handler<R = unknown> = (c: Ctx) => R | Response | Promise<R | Response>;
type Method = "GET" | "POST" | "PATCH" | "DELETE";
type Options = {
  prefix?: string;
  /** Refuse writes whose body is not JSON. */
  jsonOnly?: boolean;
};
type RouteOptions = { edgeMaxAge?: number; bodyLimit?: number; sessionless?: boolean };
type Route = {
  method: Method;
  re: RegExp;
  key: string;
  fn: Handler;
  jsonOnly: boolean;
  bodyLimit: number;
  edgeMaxAge?: number;
  sessionless: boolean;
};

const DEFAULT_BODY_LIMIT = 1024 * 1024;

const ETAG_CACHE_LIMIT = 1024;

export class Router {
  private index = new RouteIndex<Route>();
  private etags = new Map<string, { expiresAt: number; etag: string }>();
  constructor(private opts: Options = {}) {}

  /** `:name` segments in the path arrive in order as c.params. */
  on<R>(method: Method, path: string, fn: Handler<R>, options: RouteOptions = {}) {
    const { re, key } = compilePath(path, this.opts.prefix);
    this.index.add({
      method,
      re,
      key,
      fn,
      jsonOnly: !!this.opts.jsonOnly,
      bodyLimit: options.bodyLimit ?? DEFAULT_BODY_LIMIT,
      edgeMaxAge: options.edgeMaxAge,
      sessionless: method === "GET" && !!options.sessionless,
    });
  }
  include(...others: Router[]) {
    for (const o of others) this.index.include(o.index);
    return this;
  }
  get<R>(path: string, fn: Handler<R>, options?: RouteOptions) {
    this.on("GET", path, fn, options);
  }
  post<R>(path: string, fn: Handler<R>, options?: RouteOptions) {
    this.on("POST", path, fn, options);
  }
  patch<R>(path: string, fn: Handler<R>, options?: RouteOptions) {
    this.on("PATCH", path, fn, options);
  }
  delete<R>(path: string, fn: Handler<R>, options?: RouteOptions) {
    this.on("DELETE", path, fn, options);
  }

  handle = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const headers = new Headers({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    try {
      if (req.method !== "GET" && crossSite(req, url)) fail(403, "crossSiteRefused");
      for (const r of this.index.candidates(req.method, url.pathname)) {
        const m = r.re.exec(url.pathname);
        if (!m) continue;
        const { user, actor } = r.sessionless ? { user: null, actor: null } : await viewerOf(req);
        const permission = memberPermission(req.method, url.pathname);
        if (permission && user?.access && !user.access.owner && !user.access.permissions.includes(permission))
          fail(403, "permissionDenied");
        await budget(req, user, url.pathname);
        // the body and query are left out: they can carry passwords and tokens
        if (req.method !== "GET" && url.pathname !== "/api/me/stop-impersonating" && impersonating(user, actor)) {
          await audit(actor!, {
            action: "user.impersonate.request",
            targetType: "user",
            targetId: user!.id,
            label: user!.username,
            subjectId: user!.id,
            note: `${req.method} ${url.pathname}`,
          });
        }
        const body = await readBody(req, r.jsonOnly, r.bodyLimit);
        const c: Ctx = {
          req,
          url,
          q: url.searchParams,
          user,
          actor,
          body,
          params: m.slice(1).map(decodeURIComponent),
          headers,
        };
        const maxAge = req.method === "GET" ? (r.edgeMaxAge ?? 0) : 0;
        const key = maxAge && !user && !actor ? url.href : null;
        const validator = req.headers.get("if-none-match");
        const cached = key && validator ? this.etags.get(key) : undefined;
        if (cached && cached.expiresAt > Date.now() && ifNoneMatch(validator, cached.etag)) {
          publicJsonHeaders(req, headers, maxAge, cached.etag);
          return new Response(null, { status: 304, headers });
        }
        const out = await r.fn(c);
        if (out instanceof Response) return out;
        if (maxAge) headers.set("Vary", "Cookie, Authorization");
        const json = JSON.stringify(out);
        if (!key || headers.has("Set-Cookie")) return new Response(json, { headers });
        const etag = weakEtag(json);
        publicJsonHeaders(req, headers, maxAge, etag);
        if (this.etags.size >= ETAG_CACHE_LIMIT && !this.etags.has(key)) {
          const oldest = this.etags.keys().next().value;
          if (oldest !== undefined) this.etags.delete(oldest);
        }
        this.etags.set(key, { expiresAt: Date.now() + maxAge * 1000, etag });
        if (ifNoneMatch(validator, etag)) return new Response(null, { status: 304, headers });
        return new Response(json, { headers });
      }
      checkMissBudget(ipOf(req));
      return fail(404, "notFound");
    } catch (e) {
      // NaN or an out-of-range number reaches Postgres as a bad value: the input was wrong
      const pgCode = (e as { cause?: { code?: string } })?.cause?.code;
      if (pgCode === "22P02" || pgCode === "22003") e = new HttpError(400, "invalidNumber");
      if (pgCode === "22021" || e instanceof URIError) e = new HttpError(400, "invalidText");
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) {
        console.error(e);
        Sentry.captureException(e, { tags: { route: `${req.method} ${url.pathname}` } });
      }
      if (e instanceof HttpError && e.retryAfter) headers.set("Retry-After", String(e.retryAfter));
      const locale = requestLocale(req);
      const error =
        e instanceof HttpError ? tr(locale, `errors.${e.key}`, e.params) : tr(locale, "errors.somethingWentWrong");
      return new Response(JSON.stringify({ error }), { status, headers });
    }
  };
}

function publicJsonHeaders(req: Request, headers: Headers, maxAge: number, etag: string) {
  headers.set("ETag", etag);
  headers.set("Vary", "Cookie, Authorization");
  headers.set("Cache-Control", "private, no-cache");
  cacheAnonymousAtEdge(req, headers, maxAge);
}

export const ipOf = (req: Request) => req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";

/** Sliding window, at most an hour long. */
export async function limit(
  key: string,
  max: number,
  seconds: number,
  msg: ErrorKey = "tooManyAttempts"
): Promise<void> {
  if (!(await attempt(key, max, seconds * 1000))) fail(429, msg);
}

/** Fixed window: cheaper than limit(), and `seconds` may be any length. */
export async function throttle(
  key: string,
  max: number,
  seconds: number,
  msg: ErrorKey = "goingABitFast"
): Promise<void> {
  const wait = await hits(key, max, seconds);
  if (wait) throw new HttpError(429, msg, wait);
}

type EndpointWindow = RateWindow & { message: ErrorKey };

export async function limitWindows(...windows: EndpointWindow[]): Promise<void> {
  const waits = await rateWindows(windows);
  const rejected = waits.findIndex((wait) => wait !== 0);
  if (rejected !== -1) {
    throw new HttpError(429, windows[rejected]!.message, Math.max(0, waits[rejected]!));
  }
}

// Site-wide request budget against scraping. Pictures have their own limit (images/routes.ts).
const READS = {
  visitor: [
    [120, 60],
    [2000, 3600],
    [10_000, 86_400],
  ],
  member: [
    [300, 60],
    [6000, 3600],
    [40_000, 86_400],
  ],
} as const;
const WRITES = [
  [60, 60],
  [600, 3600],
  [3000, 86_400],
] as const;
const PER_ADDRESS = [
  [600, 60],
  [12_000, 3600],
] as const;
const SLOW = "goingTooFast";
const MAX_MISS_ADDRESSES = 10_000;
const misses = new Map<string, number>();
let missWindow = -1;

function checkMissBudget(ip: string) {
  const [max, seconds] = PER_ADDRESS[0];
  const windowMs = seconds * 1000;
  const at = Date.now();
  const window = Math.floor(at / windowMs);
  if (window !== missWindow) {
    missWindow = window;
    misses.clear();
  }
  const seen = misses.get(ip);
  if ((seen ?? 0) >= max || (seen === undefined && misses.size >= MAX_MISS_ADDRESSES)) {
    throw new HttpError(429, SLOW, Math.ceil(((window + 1) * windowMs - at) / 1000));
  }
  misses.set(ip, (seen ?? 0) + 1);
}

async function budget(req: Request, user: Viewer | null, matchedPath: string): Promise<void> {
  if (user && isStaff(user)) return;
  const isRead = req.method === "GET";
  if (isRead && matchedPath.startsWith("/api/image/")) return;
  const ip = ipOf(req);
  const who = user ? `u${user.id}` : `ip${ip}`;
  let rules: readonly (readonly [number, number])[];
  if (isRead) rules = READS[user ? "member" : "visitor"];
  // imports upload in big chunks and have their own limits (listening/imports.ts)
  else if (user && matchedPath.startsWith("/api/import")) rules = [];
  else rules = WRITES;
  if (user && req.method === "POST" && rules === WRITES) {
    const cap =
      matchedPath === "/api/tags"
        ? contributionLimit(user, "tagLimit")
        : matchedPath === "/api/image"
          ? contributionLimit(user, "imageLimit")
          : 0;
    if (cap > WRITES[1][0]) {
      rules = [WRITES[0], [cap, 3600], [Math.max(WRITES[2][0], cap * 5), 86_400]];
    }
  }
  const kind = isRead ? "r" : "w";
  const wait = await hitWindows([
    ...rules.map(([max, secs]) => [`api-${kind}:${who}`, max, secs] as const),
    ...PER_ADDRESS.map(([max, secs]) => [`api-ip:${ip}`, max, secs] as const),
  ]);
  if (wait) throw new HttpError(429, SLOW, wait);
}

function hostOf(origin: string) {
  try {
    return new URL(origin.includes("://") ? origin : `https://${origin}`).host;
  } catch {
    return origin;
  }
}

const trustedHosts = new Set(
  (process.env.TRUSTED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map(hostOf)
);

export function crossSite(req: Request, url: URL) {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try {
    const host = new URL(origin).host;
    return host !== url.host && !trustedHosts.has(host);
  } catch {
    return true;
  }
}

/** Stops reading once the body passes `max`, so an oversized or chunked body is never held in full. */
export async function readCapped(req: Request, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const declared = Number(req.headers.get("content-length"));
  if (declared > max) return null;
  let out = new Uint8Array(Number.isSafeInteger(declared) && declared > 0 ? declared : 8192);
  let n = 0;
  for await (const chunk of req.body ?? []) {
    if (n + chunk.length > max) return null;
    if (n + chunk.length > out.length) {
      let size = out.length * 2;
      while (size < n + chunk.length) size *= 2;
      const grown = new Uint8Array(Math.min(size, max));
      grown.set(out.subarray(0, n));
      out = grown;
    }
    out.set(chunk, n);
    n += chunk.length;
  }
  return n === out.length ? out : new Uint8Array(out.buffer, 0, n);
}

async function readBody(req: Request, jsonOnly: boolean, limit: number): Promise<Body> {
  if (req.method === "GET") return {};
  const isJson = (req.headers.get("content-type") || "").includes("application/json");
  if (!isJson) {
    if (jsonOnly && req.method === "POST") fail(415, "sendJson");
    return {};
  }
  const raw = await readCapped(req, limit);
  if (!raw) return fail(413, "payloadTooLarge");
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(raw)) ?? {};
  } catch {
    return bad("invalidJsonBody");
  }
  if (typeof body !== "object" || Array.isArray(body)) return bad("invalidJsonBody");
  return body as Body;
}

export function paging(q: URLSearchParams, def = 50, max = 200) {
  // floored: a fractional value would fail in SQL
  const limit = Math.min(max, Math.max(1, Math.floor(Number(q.get("limit"))) || def));
  const page = Math.max(1, Math.floor(Number(q.get("page"))) || 1);
  return { limit, page, offset: (page - 1) * limit };
}

export const int = (v: unknown): number | null => {
  let n = NaN;
  if (typeof v === "number") n = v;
  else if (typeof v === "string" && v.trim() !== "") n = Number(v);
  return Number.isInteger(n) ? n : null;
};

/** An omitted field keeps `current`; anything but a real boolean is refused. */
export const bool = (v: unknown, current: boolean): boolean =>
  v === undefined ? current : typeof v === "boolean" ? v : bad("invalidBoolean");

export const oneOf = <T extends string>(v: unknown, allowed: readonly T[]): T | null =>
  typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : null;
