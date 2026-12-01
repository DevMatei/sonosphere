import type { Server, ServerWebSocket } from "bun";
import { sessionActorIds, viewerOf } from "./auth/session";
import { crossSite, ipOf, tokenOf } from "./http";
import { hits, publish, subscribe } from "./kv";
import { nowPlayingExpiry } from "./listening/now-playing";
import { lifetimeRecentKey, recentTotals } from "./listening/recent-cache";
import { findById, findNames, followersWatchingListening, type User } from "./users/repo";
import { canSee } from "./users/service";
import type { FollowingListeningEvent, ListeningEvent, SelfNowPlayingEvent } from "../shared/live";
import { logger } from "../shared/log";
import * as Sentry from "@sentry/bun";

const log = logger("realtime");

export type SocketData = {
  userId: number;
  actorId: number;
  token: string;
  ip: string;
  listening: Set<number>;
  listenVersion: number;
  resolved: Map<string, User | null>;
  checkedAt: number;
  typedAt: number;
  msgs: number;
  windowAt: number;
  publicUserId?: number;
  publicOrigin?: string;
};
type Sock = ServerWebSocket<SocketData>;
const sockets = new Map<number, Set<Sock>>();
const nowPlayingReads = new Map<number, Promise<number | null>>();
const listeningSockets = new Map<number, Set<Sock>>();
const followingSockets = new Map<number, Set<Sock>>();
const anonymousByIp = new Map<string, number>();
const MAX_PER_USER = 4;
const UPGRADE_WINDOW_SECONDS = 60;
const MAX_BLOCKED_IPS = 10_000;
const SESSION_RECHECK_MS = 5 * 60_000;
let blockedWindow = -1;
const blockedIps = new Set<string>();
/** Handlers must check every field other than `t`. */
type ClientMessage = { t: string; [key: string]: unknown };
const PING = '{"t":"ping"}';
const PONG = '{"t":"pong"}';
const isClientMessage = (value: unknown): value is ClientMessage =>
  !!value && typeof value === "object" && "t" in value && typeof value.t === "string";
function parseClientMessage(raw: string): ClientMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return isClientMessage(parsed) ? parsed : null;
}
let onClient: (userId: number, msg: ClientMessage) => void = () => {};
export const onClientMessage = (fn: typeof onClient) => {
  onClient = fn;
};

// Once the shared quota rejects an IP, further requests cannot pass until the window resets.
async function upgradeWait(ip: string) {
  const windowMs = UPGRADE_WINDOW_SECONDS * 1000;
  const now = Date.now();
  const window = Math.floor(now / windowMs);
  if (window !== blockedWindow) {
    blockedIps.clear();
    blockedWindow = window;
  }
  const resetsAt = (window + 1) * windowMs;
  if (blockedIps.has(ip)) return Math.ceil((resetsAt - now) / 1000);

  const wait = await hits(`ws:${ip}`, 30, UPGRADE_WINDOW_SECONDS);
  if (wait && blockedWindow === window && Date.now() < resetsAt && blockedIps.size < MAX_BLOCKED_IPS) {
    blockedIps.add(ip);
  }
  return wait;
}

export async function upgrade(req: Request, server: Server<SocketData>): Promise<Response | undefined> {
  // Browsers attach cookies to cross-site WebSocket handshakes.
  if (!req.headers.get("origin") || crossSite(req, new URL(req.url))) return new Response("Forbidden", { status: 403 });
  const ip = ipOf(req);
  const wait = await upgradeWait(ip);
  if (wait) return new Response("Too many connections", { status: 429, headers: { "Retry-After": String(wait) } });
  const token = tokenOf(req);
  const { user, actor } = await viewerOf(req, true);
  if (token && !actor) return new Response("Unauthorized", { status: 401 });
  const connections = user ? (sockets.get(user.id)?.size ?? 0) : (anonymousByIp.get(ip) ?? 0);
  if (connections >= MAX_PER_USER) return new Response("Too many connections", { status: 429 });
  const data: SocketData = {
    userId: user?.id ?? 0,
    actorId: actor?.id ?? 0,
    token,
    ip,
    listening: new Set(),
    listenVersion: 0,
    resolved: new Map(),
    checkedAt: Date.now() - Math.floor(Math.random() * SESSION_RECHECK_MS),
    typedAt: 0,
    msgs: 0,
    windowAt: Date.now(),
  };
  return server.upgrade(req, { data }) ? undefined : new Response("Expected a WebSocket", { status: 426 });
}

const closeQuietly = (ws: Sock, reason: string) => {
  try {
    ws.close(1008, reason);
  } catch (e) {
    log.debug("could not close socket", { userId: ws.data.userId, reason, error: e });
  }
};

function clearListening(ws: Sock) {
  for (const id of ws.data.listening) {
    const set = listeningSockets.get(id);
    if (!set) continue;
    set.delete(ws);
    if (!set.size) listeningSockets.delete(id);
  }
  ws.data.listening.clear();
}

const followingListeningEvent: FollowingListeningEvent = { t: "following-listening" };
const followingListeningText = JSON.stringify(followingListeningEvent);

function sendFollowingListening(ws: Sock) {
  try {
    ws.send(followingListeningText);
  } catch (e) {
    log.debug("could not send following listening event", { userId: ws.data.userId, error: e });
  }
}

function stopFollowingListening(ws: Sock) {
  const userId = ws.data.userId;
  const set = followingSockets.get(userId);
  if (!set) return;
  set.delete(ws);
  if (!set.size) followingSockets.delete(userId);
}

export const websocket = {
  maxPayloadLength: 1024,
  idleTimeout: 120,
  open(ws: Sock) {
    let set = sockets.get(ws.data.userId);
    if (!set) {
      set = new Set();
      sockets.set(ws.data.userId, set);
    }
    set.add(ws);
    if (ws.data.userId) syncNowPlaying(ws.data.userId);
    else anonymousByIp.set(ws.data.ip, (anonymousByIp.get(ws.data.ip) ?? 0) + 1);
  },
  message(ws: Sock, raw: string | Buffer) {
    const d = ws.data;
    const t = Date.now();
    if (t - d.windowAt > 10_000) {
      d.windowAt = t;
      d.msgs = 0;
    }
    if (++d.msgs > 40) {
      ws.close(1008, "Too many messages");
      return;
    }
    if (typeof raw !== "string") return;
    if (raw === PING) {
      ws.send(PONG);
      return;
    }
    const msg = parseClientMessage(raw);
    if (!msg) return;
    if (msg.t === "ping") {
      ws.send(PONG);
      return;
    }
    if (msg.t === "listen") {
      const names = msg.names;
      if (!Array.isArray(names) || names.length > 8 || names.some((n) => typeof n !== "string" || n.length > 60))
        return;
      const version = ++d.listenVersion;
      clearListening(ws);
      const unique = [...new Set(names as string[])];
      const unresolved = unique.filter((name) => !d.resolved.has(name));
      (unresolved.length ? findNames(unresolved) : Promise.resolve(new Map<string, User>()))
        .then((found) => {
          if (version !== d.listenVersion) return;
          for (const name of unresolved) d.resolved.set(name, found.get(name) ?? null);
          const targets = new Map<number, User>();
          for (const name of unique) {
            const user = d.resolved.get(name);
            if (user && !user.banned) targets.set(user.id, user);
          }
          d.listening = new Set(targets.keys());
          const viewer = d.userId ? { id: d.userId } : null;
          const texts: [number, string][] = [];
          for (const target of targets.values()) {
            let set = listeningSockets.get(target.id);
            if (!set) {
              set = new Set();
              listeningSockets.set(target.id, set);
            }
            set.add(ws);
            // Refresh after subscribing as well, closing the gap between the initial GET and subscription.
            if (canSee(target, viewer)) texts.push([target.id, listeningText(target, "scrobbles")]);
          }
          for (const [id, text] of texts) {
            try {
              ws.send(text);
            } catch (e) {
              log.debug("could not send listening event", { userId: d.userId, targetId: id, error: e });
            }
          }
        })
        .catch((e) => {
          log.error("could not resolve live subscriptions", { userId: d.userId, error: e });
          Sentry.captureException(e);
        });
      return;
    }
    if (!d.userId) return;
    if (msg.t === "listen-following") {
      if (typeof msg.on !== "boolean") return;
      if (!msg.on) {
        stopFollowingListening(ws);
        return;
      }
      let set = followingSockets.get(d.userId);
      if (!set) {
        set = new Set();
        followingSockets.set(d.userId, set);
      }
      set.add(ws);
      // Refresh once subscribed to close the gap since the initial GET or the last connection.
      sendFollowingListening(ws);
      return;
    }
    if (msg.t === "typing") {
      if (t - d.typedAt < 1500) return;
      d.typedAt = t;
    }
    try {
      onClient(d.userId, msg);
    } catch (e) {
      log.error("live client message handler failed", { userId: d.userId, type: msg.t, error: e });
      Sentry.captureException(e);
    }
  },
  close(ws: Sock) {
    ws.data.listenVersion++;
    clearListening(ws);
    stopFollowingListening(ws);
    if (!ws.data.userId) {
      const count = anonymousByIp.get(ws.data.ip) ?? 0;
      if (count <= 1) anonymousByIp.delete(ws.data.ip);
      else anonymousByIp.set(ws.data.ip, count - 1);
    }
    const set = sockets.get(ws.data.userId);
    if (!set) return;
    set.delete(ws);
    if (!set.size) sockets.delete(ws.data.userId);
  },
};

// a user's tabs may be connected to different processes, so events fan out through Valkey
type ListeningChange = { u: number; change: ListeningEvent["change"]; nowPlayingChanged?: true };
type Fanout =
  | { u: number; e?: object; bye?: true }
  | { us: number[]; e: object }
  | { listening: number; change: ListeningEvent["change"] }
  | { ls: ListeningChange[] }
  | { profile: number }
  | { following: number[] };
type ListeningTarget = Pick<User, "id" | "username" | "hideRecent" | "privateListening" | "banned">;
const LISTENING_CACHE_MS = 60_000;
const LISTENING_FLUSH_MS = 100;
const listeningTargets = new Map<number, { user: ListeningTarget; expires: number }>();
const listeningSubscribers = new Set<(userId: number) => void>();
const profileSubscribers = new Set<(userId: number) => void>();

export function onListeningProfileChange(fn: (userId: number) => void) {
  profileSubscribers.add(fn);
}

export function onListeningChange(fn: (userId: number) => void) {
  listeningSubscribers.add(fn);
  return () => {
    listeningSubscribers.delete(fn);
  };
}
subscribe("live", (raw) => {
  let m: Fanout;
  try {
    m = JSON.parse(raw) as Fanout;
  } catch {
    return;
  }
  if ("profile" in m) {
    listeningTargets.delete(m.profile);
    for (const fn of profileSubscribers) fn(m.profile);
    fanoutFollowingListening([m.profile], true);
    return;
  }
  if ("following" in m) {
    deliverFollowingListening(m.following);
    return;
  }
  if ("ls" in m) {
    fanoutFollowingListening(m.ls.map(({ u }) => u));
    for (const { u, change, nowPlayingChanged } of m.ls) {
      if (change === "scrobbles") recentTotals.delete(lifetimeRecentKey(u));
      if (change === "nowplaying" || nowPlayingChanged) syncNowPlaying(u);
      for (const fn of listeningSubscribers) fn(u);
      fanoutListening(u, change).catch((e) => {
        log.error("live listening fanout failed", { userId: u, error: e });
        Sentry.captureException(e);
      });
    }
    return;
  }
  if ("listening" in m) {
    if (m.change === "scrobbles") recentTotals.delete(lifetimeRecentKey(m.listening));
    if (m.change === "nowplaying") syncNowPlaying(m.listening);
    fanoutFollowingListening([m.listening]);
    for (const fn of listeningSubscribers) fn(m.listening);
    fanoutListening(m.listening, m.change).catch((e) => {
      log.error("live listening fanout failed", { userId: m.listening, error: e });
      Sentry.captureException(e);
    });
    return;
  }
  if ("us" in m) {
    const text = JSON.stringify(m.e);
    for (const userId of m.us) deliver(userId, text);
    return;
  }
  const set = sockets.get(m.u);
  if (!set) return;
  if (m.bye) {
    for (const ws of set) closeQuietly(ws, "Signed out");
    return;
  }
  deliver(m.u, JSON.stringify(m.e));
});
const send = (m: Fanout) => {
  publish("live", JSON.stringify(m)).catch((e) => {
    log.error("live update publish failed", { error: e });
    Sentry.captureException(e);
  });
};

function deliver(userId: number, text: string) {
  const set = sockets.get(userId);
  if (!set) return;
  for (const ws of set) {
    try {
      ws.send(text);
    } catch (e) {
      log.debug("could not send live update", { userId, error: e });
    }
  }
}

function syncNowPlaying(userId: number) {
  if (!userId || !sockets.has(userId)) return;
  const read = nowPlayingExpiry(userId);
  nowPlayingReads.set(userId, read);
  read
    .then((expiresAt) => {
      if (nowPlayingReads.get(userId) !== read) return;
      const event: SelfNowPlayingEvent = { t: "self-now-playing", userId, expiresAt };
      deliver(userId, JSON.stringify(event));
    })
    .catch((e) => {
      log.error("could not read live now-playing state", { userId, error: e });
      Sentry.captureException(e);
    })
    .finally(() => {
      if (nowPlayingReads.get(userId) === read) nowPlayingReads.delete(userId);
    });
}

export function push(userId: number, event: object) {
  send({ u: userId, e: event });
}

export function pushMany(userIds: Iterable<number>, event: object) {
  const us = [...new Set(userIds)];
  if (us.length === 1) return push(us[0]!, event);
  if (us.length > 1) send({ us, e: event });
}

export function followingListeningChanged(...viewerIds: number[]) {
  send({ following: viewerIds });
}

function deliverFollowingListening(viewerIds: number[]) {
  for (const id of viewerIds) {
    for (const ws of followingSockets.get(id) ?? []) sendFollowingListening(ws);
  }
}

function fanoutFollowingListening(followeeIds: number[], profileChanged = false) {
  if (!followeeIds.length || !followingSockets.size) return;
  followersWatchingListening(followeeIds, [...followingSockets.keys()], profileChanged)
    .then(deliverFollowingListening)
    .catch((e) => {
      log.error("following listening fanout failed", { error: e });
      Sentry.captureException(e);
    });
}

function listeningText(target: ListeningTarget, change: ListeningEvent["change"]) {
  const event: ListeningEvent = { t: "listening", userId: target.id, name: target.username, change };
  return JSON.stringify(event);
}

async function listeningTarget(userId: number): Promise<ListeningTarget | null> {
  const cached = listeningTargets.get(userId);
  if (cached && cached.expires > Date.now()) return cached.user;
  const user = await findById(userId);
  if (!user) {
    listeningTargets.delete(userId);
    return null;
  }
  const target = {
    id: user.id,
    username: user.username,
    hideRecent: user.hideRecent,
    privateListening: user.privateListening,
    banned: user.banned,
  };
  listeningTargets.set(userId, { user: target, expires: Date.now() + LISTENING_CACHE_MS });
  return target;
}

async function fanoutListening(userId: number, change: ListeningEvent["change"]) {
  if (!listeningSockets.has(userId)) return;
  const target = await listeningTarget(userId);
  if (!target || target.banned) return;
  const set = listeningSockets.get(userId);
  if (!set) return;
  const text = listeningText(target, change);
  const publiclyVisible = !target.hideRecent && !target.privateListening;
  for (const ws of set) {
    if (!publiclyVisible && ws.data.userId !== target.id) continue;
    try {
      ws.send(text);
    } catch (e) {
      log.debug("could not send listening event", { userId: ws.data.userId, targetId: target.id, error: e });
    }
  }
}

const listeningFlush = globalThis as {
  __spinListeningChanges?: Map<number, ListeningChange>;
  __spinListeningTimer?: ReturnType<typeof setTimeout>;
};
const pendingListeningChanges = (listeningFlush.__spinListeningChanges ??= new Map());

function flushListeningChanges() {
  listeningFlush.__spinListeningTimer = undefined;
  if (!pendingListeningChanges.size) return;
  const ls = [...pendingListeningChanges.values()];
  pendingListeningChanges.clear();
  send({ ls });
}

export function listeningChangedMany(userIds: Iterable<number>, change: ListeningEvent["change"]) {
  for (const u of userIds) {
    if (change === "scrobbles") recentTotals.delete(lifetimeRecentKey(u));
    const pending = pendingListeningChanges.get(u);
    if (!pending || pending.change === change) {
      pendingListeningChanges.set(u, pending ?? { u, change });
    } else {
      pendingListeningChanges.set(u, { u, change: "scrobbles", nowPlayingChanged: true });
    }
  }
  if (listeningFlush.__spinListeningTimer || !pendingListeningChanges.size) return;
  listeningFlush.__spinListeningTimer = setTimeout(flushListeningChanges, LISTENING_FLUSH_MS);
}

export function listeningChanged(userId: number, change: ListeningEvent["change"]) {
  listeningChangedMany([userId], change);
}

export function listeningProfileChanged(userId: number) {
  listeningTargets.delete(userId);
  send({ profile: userId });
}

export function disconnect(userId: number) {
  send({ u: userId, bye: true });
}

const sweep = globalThis as { __spinSocketSweep?: ReturnType<typeof setInterval> };
clearInterval(sweep.__spinSocketSweep);
let sweeping = false;
sweep.__spinSocketSweep = setInterval(async () => {
  if (sweeping || sockets.size === (sockets.has(0) ? 1 : 0)) return;
  sweeping = true;
  try {
    const at = Date.now();
    const byToken = new Map<string, Sock[]>();
    for (const [userId, set] of sockets) {
      if (!userId) continue;
      for (const ws of set) {
        if (at - ws.data.checkedAt < SESSION_RECHECK_MS) continue;
        ws.data.checkedAt = at;
        const group = byToken.get(ws.data.token);
        if (group) group.push(ws);
        else byToken.set(ws.data.token, [ws]);
      }
    }
    const tokens = [...byToken.keys()];
    const batchSize = 1000;
    for (let start = 0; start < tokens.length; start += batchSize) {
      const batch = tokens.slice(start, start + batchSize);
      const actors = await sessionActorIds(batch).catch(() => null);
      for (const token of batch) {
        const actorId = actors?.get(token);
        for (const ws of byToken.get(token)!) {
          if (actorId !== ws.data.actorId) closeQuietly(ws, "Session ended");
        }
      }
    }
  } finally {
    sweeping = false;
  }
}, 60_000);
