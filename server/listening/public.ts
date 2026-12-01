import type { Server, ServerWebSocket } from "bun";
import { HttpError, ipOf } from "../http";
import { hits } from "../kv";
import { onListeningChange, onListeningProfileChange, type SocketData } from "../realtime";
import { findById, findByName, type User } from "../users/repo";
import { canSee } from "../users/service";
import { nowPlaying } from "./repo";
import type { PublicNowPlaying } from "../../shared/live";
import { logger } from "../../shared/log";
import * as Sentry from "@sentry/bun";
import docs from "../../shared/i18n/en/openapi";
import { integer, json, nullable, object, query, text, type ApiEndpoint } from "../openapi";

const snapshotPath = "/api/user/nowplaying";
const streamPath = `${snapshotPath}/stream`;
const socketPath = `${snapshotPath}/ws`;
const nameSchema = { ...text, minLength: 1, maxLength: 60 };
const nameParameter = query("name", nameSchema, true);
const eventStream = "text/event-stream";
const log = logger("listening");

const snapshotSchema = object({
  t: { ...text, const: "nowplaying" },
  user: object({ username: text }),
  nowPlaying: nullable(
    object({
      trackId: integer,
      title: text,
      artist: text,
      album: nullable(text),
      duration: integer,
      startedAt: integer,
      imageUrl: nullable({ ...text, format: "uri" }),
    })
  ),
});
const errorSchema = object({ error: text });
const errors = {
  400: json(errorSchema, docs.badName),
  403: json(errorSchema, docs.privateListening),
  404: json(errorSchema, docs.userMissing),
  429: { ...json(errorSchema, docs.rateLimit), headers: { "Retry-After": { schema: integer } } },
  500: json(errorSchema, docs.error),
};
export const publicPlayingOpenApi: readonly ApiEndpoint[] = [
  {
    method: "GET",
    path: snapshotPath,
    operation: {
      tags: [docs.nowPlaying],
      summary: docs.snapshot,
      parameters: [nameParameter],
      responses: { 200: json(snapshotSchema), ...errors },
    },
  },
  {
    method: "GET",
    path: streamPath,
    operation: {
      tags: [docs.nowPlaying],
      summary: docs.stream,
      description: docs.streamEvents,
      parameters: [nameParameter],
      responses: {
        200: {
          description: docs.ok,
          content: {
            [eventStream]: {
              schema: text,
              examples: {
                nowplaying: {
                  value:
                    'event: nowplaying\ndata: {"t":"nowplaying","user":{"username":"USERNAME"},"nowPlaying":null}\n\n',
                },
              },
            },
          },
        },
        ...errors,
      },
    },
  },
];

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Last-Event-ID, Content-Type",
  "Access-Control-Expose-Headers": "Retry-After",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};
const MAX_PER_IP = 6;
type Connection = {
  userId: number;
  ip: string;
  origin: string;
  send: (text: string, event: "nowplaying" | "unavailable" | "heartbeat") => void;
  close: () => void;
  last?: string;
  busy?: boolean;
  dirty?: boolean;
  closed?: boolean;
};
const connections = new Map<number, Set<Connection>>();
const connectionsByIp = new Map<string, number>();
const socketConnections = new Map<ServerWebSocket<SocketData>, Connection>();
const SNAPSHOT_MS = 15_000;
const MAX_SNAPSHOT_ORIGINS = 8;
type StreamSnapshot = { loaded: Awaited<ReturnType<typeof loadSnapshot>>; byOrigin: Map<string, string> };
const snapshots = new Map<number, { expiresAt: number; value: Promise<StreamSnapshot> }>();
const identities = new Map<number, { expiresAt: number; user: Promise<User> }>();

function errorResponse(error: unknown) {
  if (!(error instanceof HttpError)) {
    log.error("public now playing request failed", { error });
    Sentry.captureException(error);
  }
  return Response.json(
    { error: error instanceof HttpError ? error.message : "Something went wrong" },
    {
      status: error instanceof HttpError ? error.status : 500,
      headers: {
        ...CORS,
        ...(error instanceof HttpError && error.retryAfter ? { "Retry-After": String(error.retryAfter) } : {}),
      },
    }
  );
}

function publicUser(user: User | null): User {
  if (!user || user.banned) throw new HttpError(404, "userNotFound");
  // This API always uses public visibility, even if the request carries the owner's session cookie.
  if (!canSee(user, null)) throw new HttpError(403, "userKeepsTheirListeningPrivate");
  return user;
}

async function requestUser(req: Request): Promise<User> {
  const wait = await hits(`public-nowplaying:${ipOf(req)}`, 60, 60);
  if (wait) throw new HttpError(429, "tooManyRequestsTryAgain", wait);
  const name = new URL(req.url).searchParams.get(nameParameter.name);
  if (name === null || name.length < nameSchema.minLength || name.length > nameSchema.maxLength)
    throw new HttpError(400, "nameRequiredMost60Characters");
  return publicUser(await findByName(name));
}

function checkCapacity(ip: string) {
  if ((connectionsByIp.get(ip) ?? 0) >= MAX_PER_IP) throw new HttpError(429, "tooManyLiveConnections", 30);
}

function originOf(req: Request) {
  const url = new URL(req.url);
  if (req.headers.get("x-forwarded-proto") === "https") url.protocol = "https:";
  return url.origin;
}

function streamUser(userId: number) {
  const at = Date.now();
  const cached = identities.get(userId);
  if (cached && cached.expiresAt > at) return cached.user;
  const user = findById(userId).then(publicUser);
  identities.set(userId, { user, expiresAt: at + SNAPSHOT_MS });
  return user;
}

async function loadSnapshot(user: User) {
  const track = await nowPlaying(user.id);
  return { username: user.username, track };
}

function streamSnapshot(userId: number) {
  const at = Date.now();
  const cached = snapshots.get(userId);
  if (cached && cached.expiresAt > at) return cached.value;
  const value = streamUser(userId)
    .then(loadSnapshot)
    .then((loaded) => ({ loaded, byOrigin: new Map<string, string>() }));
  snapshots.set(userId, { value, expiresAt: at + SNAPSHOT_MS });
  return value;
}

function snapshot({ username, track }: Awaited<ReturnType<typeof loadSnapshot>>, origin: string): PublicNowPlaying {
  return {
    t: "nowplaying",
    user: { username },
    nowPlaying: track
      ? {
          trackId: track.trackId,
          title: track.title,
          artist: track.artist,
          album: track.album,
          duration: track.duration,
          startedAt: track.startedAt,
          imageUrl: track.image ? `${origin}/api/image/${encodeURIComponent(track.image)}` : null,
        }
      : null,
  };
}

function remove(c: Connection) {
  if (c.closed) return;
  c.closed = true;
  const set = connections.get(c.userId);
  if (!set?.delete(c)) return;
  if (!set.size) {
    connections.delete(c.userId);
    snapshots.delete(c.userId);
    identities.delete(c.userId);
  }
  const count = connectionsByIp.get(c.ip) ?? 0;
  if (count <= 1) connectionsByIp.delete(c.ip);
  else connectionsByIp.set(c.ip, count - 1);
}

function attach(c: Connection) {
  checkCapacity(c.ip);
  const set = connections.get(c.userId) ?? new Set<Connection>();
  set.add(c);
  connections.set(c.userId, set);
  connectionsByIp.set(c.ip, (connectionsByIp.get(c.ip) ?? 0) + 1);
  void refresh(c);
}

async function refresh(c: Connection) {
  if (c.closed) return;
  if (c.busy) {
    c.dirty = true;
    return;
  }
  c.busy = true;
  try {
    const { loaded, byOrigin } = await streamSnapshot(c.userId);
    if (c.dirty) return;
    let text = byOrigin.get(c.origin);
    if (text === undefined) {
      text = JSON.stringify(snapshot(loaded, c.origin));
      if (byOrigin.size < MAX_SNAPSHOT_ORIGINS) byOrigin.set(c.origin, text);
    }
    if (!c.closed && text !== c.last) {
      c.send(text, "nowplaying");
      c.last = text;
    }
  } catch (e) {
    if (!c.closed) {
      try {
        if (e instanceof HttpError && (e.status === 403 || e.status === 404))
          c.send(JSON.stringify({ t: "unavailable" }), "unavailable");
      } catch {
        // The client may have disconnected while the snapshot was loading.
      } finally {
        remove(c);
        c.close();
      }
    }
    if (!(e instanceof HttpError)) {
      log.error("public now playing stream refresh failed", { userId: c.userId, error: e });
      Sentry.captureException(e);
    }
  } finally {
    c.busy = false;
    if (c.dirty) {
      c.dirty = false;
      void refresh(c);
    }
  }
}

function refreshUser(userId: number) {
  snapshots.delete(userId);
  for (const c of connections.get(userId) ?? []) void refresh(c);
}

onListeningChange(refreshUser);
onListeningProfileChange((userId) => {
  identities.delete(userId);
  refreshUser(userId);
});

// Heartbeats keep proxies from buffering idle streams; snapshots also catch privacy changes and expiry.
const timers = globalThis as { __spinPublicPlaying?: ReturnType<typeof setInterval> };
clearInterval(timers.__spinPublicPlaying);
timers.__spinPublicPlaying = setInterval(() => {
  for (const set of connections.values())
    for (const c of set) {
      try {
        c.send("", "heartbeat");
      } catch {
        remove(c);
        c.close();
        continue;
      }
      void refresh(c);
    }
}, 15_000);

/** Public, credential-free GET/OPTIONS endpoints. Deliberately bypasses session-based API routing. */
async function publicNowPlaying(req: Request, server?: Server<SocketData>): Promise<Response | undefined> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "GET")
    return Response.json({ error: "Use GET" }, { status: 405, headers: { ...CORS, Allow: "GET, OPTIONS" } });
  try {
    const user = await requestUser(req);
    const url = new URL(req.url);
    if (url.pathname === socketPath) {
      checkCapacity(ipOf(req));
      const data: SocketData = {
        userId: 0,
        actorId: 0,
        token: "",
        ip: ipOf(req),
        listening: new Set(),
        listenVersion: 0,
        resolved: new Map(),
        checkedAt: Date.now(),
        typedAt: 0,
        msgs: 0,
        windowAt: Date.now(),
        publicUserId: user.id,
        publicOrigin: originOf(req),
      };
      if (server?.upgrade(req, { data })) return;
      return Response.json({ error: "Expected a WebSocket" }, { status: 426, headers: CORS });
    }
    if (url.pathname !== streamPath)
      return Response.json(snapshot(await loadSnapshot(user), originOf(req)), { headers: CORS });
    checkCapacity(ipOf(req));
    let connection: Connection | undefined;
    let dispose = () => {};
    const stream = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          const encoder = new TextEncoder();
          const close = () => {
            if (connection) remove(connection);
            req.signal.removeEventListener("abort", dispose);
            try {
              controller.close();
            } catch (e) {
              log.debug("could not close stream controller", { userId: connection?.userId, error: e });
            }
          };
          connection = {
            userId: user.id,
            ip: ipOf(req),
            origin: originOf(req),
            close,
            send(text, event) {
              if ((controller.desiredSize ?? 1) <= 0) throw new Error("Stream consumer is too slow");
              controller.enqueue(
                encoder.encode(event === "heartbeat" ? ": keepalive\n\n" : `event: ${event}\ndata: ${text}\n\n`)
              );
            },
          };
          dispose = close;
          req.signal.addEventListener("abort", dispose, { once: true });
          if (req.signal.aborted) {
            close();
            return;
          }
          attach(connection);
        },
        cancel() {
          dispose();
        },
      },
      { highWaterMark: 4 }
    );
    // Disable Bun's request idle timeout: SSE has its own 15-second keepalive.
    server?.timeout(req, 0);
    return new Response(stream, {
      headers: {
        ...CORS,
        "Content-Type": `${eventStream}; charset=utf-8`,
        "Cache-Control": "no-cache, no-store, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (e) {
    return errorResponse(e);
  }
}

export const publicPlayingRoutes = {
  [snapshotPath]: publicNowPlaying,
  [streamPath]: publicNowPlaying,
  [socketPath]: publicNowPlaying,
};

export const publicPlayingWebsocket = {
  open(ws: ServerWebSocket<SocketData>) {
    const c: Connection = {
      userId: ws.data.publicUserId!,
      ip: ws.data.ip,
      origin: ws.data.publicOrigin!,
      send(text, event) {
        const sent = ws.send(event === "heartbeat" ? '{"t":"ping"}' : text);
        if (sent === -1 || sent === 0) throw new Error("WebSocket consumer is unavailable");
      },
      close: () => {
        socketConnections.delete(ws);
        ws.close(1008, "Public stream ended");
      },
    };
    try {
      attach(c);
      socketConnections.set(ws, c);
    } catch {
      ws.close(1013, "Too many live connections");
    }
  },
  message(_ws: ServerWebSocket<SocketData>, _raw: string | Buffer) {
    // Receive-only: cookies, messaging commands and subscription messages have no effect here.
  },
  close(ws: ServerWebSocket<SocketData>) {
    const c = socketConnections.get(ws);
    if (c) remove(c);
    socketConnections.delete(ws);
  },
};
