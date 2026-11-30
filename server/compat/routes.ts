import { ApiError, call, compatMethods, type Params } from "./service";
import { HttpError, ipOf, limit } from "../http";
import { hits } from "../kv";
import * as Sentry from "@sentry/bun";
import docs from "../../shared/i18n/en/openapi";
import { integer, object, query, text, type ApiEndpoint } from "../openapi";
import { requiresApp } from "./access";
import { logger } from "../../shared/log";
import { failed, ok, paramsOf } from "./wire";

const compatPath = "/2.0/";
const log = logger("compat");
const tags = ["Last.fm"];
const commonFields = {
  format: { ...text, enum: ["json", "xml"], default: "xml", description: docs.lastfmFormat },
  api_key: text,
  api_sig: text,
  sk: text,
  user: text,
  artist: text,
  album: text,
  track: text,
  tag: text,
  limit: integer,
  page: integer,
  period: text,
  from: integer,
  to: integer,
};
const readMethod = {
  ...text,
  enum: compatMethods.filter((name) => !requiresApp(name, undefined)),
  description: docs.lastfmMethod,
};
const postMethod = { ...readMethod, enum: compatMethods };
const postSchema = object(
  {
    method: postMethod,
    ...commonFields,
    timestamp: integer,
    duration: integer,
    token: text,
    username: text,
    password: { ...text, format: "password" },
    tags: text,
  },
  []
);
const commonParameters = Object.entries(commonFields).map(([name, schema]) => query(name, schema));
const responses = {
  200: {
    description: docs.ok,
    content: { "application/json": { schema: { type: "object" } }, "text/xml": { schema: text } },
  },
  default: {
    description: docs.error,
    content: {
      "application/json": { schema: object({ error: integer, message: text }) },
      "text/xml": { schema: text },
    },
  },
};
const scrobbleExample = {
  value: {
    method: "track.scrobble",
    api_key: "YOUR_API_KEY",
    api_sig: "YOUR_SIGNATURE",
    sk: "YOUR_SESSION_KEY",
    artist: "Glass Harbor",
    track: "When the Echoes Come",
    timestamp: 1795219200,
    format: "json",
  },
};
export const compatOpenApi: readonly ApiEndpoint[] = [
  {
    method: "GET",
    path: compatPath,
    operation: {
      tags,
      summary: docs.lastfmRead,
      description: docs.lastfmReadDetails,
      parameters: [query("method", readMethod, true), ...commonParameters],
      responses,
    },
  },
  {
    method: "POST",
    path: compatPath,
    operation: {
      tags,
      summary: docs.lastfmPost,
      description: docs.lastfmPostDetails,
      parameters: [query("method", postMethod), ...commonParameters],
      requestBody: {
        content: {
          "application/x-www-form-urlencoded": { schema: postSchema, examples: { scrobble: scrobbleExample } },
          "application/json": { schema: postSchema, examples: { scrobble: scrobbleExample } },
        },
      },
      responses,
    },
  },
];

// A body that cannot be read is ignored.
async function params(req: Request, url: URL): Promise<Params> {
  return paramsOf(url, req.method === "POST" ? await req.text().catch(() => "") : "", req.headers.get("content-type"));
}

// About five calls a second, like Last.fm. Error 29 is what scrobbler apps back off on.
export async function throttled(key: string, json: boolean): Promise<Response | null> {
  const waits = await Promise.all([hits(key, 300, 60), hits(key, 6000, 3600), hits(key, 50_000, 86_400)]);
  const wait = Math.max(...waits);
  if (!wait) return null;
  const r = failed(json, 29, "Rate limit exceeded", 429);
  r.headers.set("Retry-After", String(wait));
  return r;
}

const FORBIDDEN = [10, 9, 4, 13];

async function handleCompat(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const p = await params(req, url);
  const json = p.format === "json";
  const ip = ipOf(req);
  const slow = await throttled(`compat:${ip}`, json);
  if (slow) return slow;
  // password sign-ins share the site log-in form's per-address limit
  if (String(p.method ?? "").toLowerCase() === "auth.getmobilesession") {
    try {
      await limit(`login:${ip}`, 10, 300);
    } catch {
      return failed(json, 29, "Rate limit exceeded", 429);
    }
  }
  try {
    return ok(json, await call(p, url.origin, ip));
  } catch (e) {
    if (e instanceof ApiError) return failed(json, e.code, e.message, FORBIDDEN.includes(e.code) ? 403 : 400);
    // rules shared with the website, such as its rate limits and who may tag
    if (e instanceof HttpError) {
      const r = failed(json, e.status === 429 ? 29 : 6, e.message, e.status);
      if (e.retryAfter) r.headers.set("Retry-After", String(e.retryAfter));
      return r;
    }
    log.error("compat request failed", { error: e });
    Sentry.captureException(e);
    return failed(json, 16, "There was a temporary error processing your request. Please try again", 500);
  }
}

export const compatRoutes = { [compatPath]: handleCompat, [compatPath.slice(0, -1)]: handleCompat };
