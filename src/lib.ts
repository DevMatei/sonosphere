import { fullTitle, titles } from "../shared/titles";
import {
  createContext,
  startTransition,
  useContext,
  useDeferredValue,
  useEffect,
  useReducer,
  useRef,
  type Dispatch,
  type SetStateAction,
  useSyncExternalStore,
} from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import type { ProfileSaved } from "../shared/account";
import type { DmClientMessage, DmEvent } from "../shared/dm";
import type { Me } from "../shared/auth";
import type {
  FollowingListeningEvent,
  ListenFollowingMessage,
  ListenMessage,
  ListeningEvent,
  SelfNowPlayingEvent,
} from "../shared/live";
import type { NotificationEvent } from "../shared/notifications";
export type { Ok, Me } from "../shared/auth";
import { locale, t } from "./i18n";

type ApiOptions<T> = {
  method?: string;
  body?: unknown;
  raw?: BodyInit;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  decode?: (response: Response) => Promise<T>;
};

/** `T` is the reply type from shared/; use `Ok` for plain acknowledgements. */
export async function api<T>(path: string, opts: ApiOptions<T> = {}): Promise<T> {
  const hasJson = opts.body !== undefined;
  const res = await fetch("/api" + path, {
    method: opts.method || (hasJson || opts.raw ? "POST" : "GET"),
    headers: { "X-Locale": locale(), ...(hasJson && { "Content-Type": "application/json" }), ...opts.headers },
    body: hasJson ? JSON.stringify(opts.body) : opts.raw,
    credentials: "same-origin",
    signal: opts.signal,
  });
  if (res.status === 204) return undefined as T;
  let data: unknown;
  try {
    if (res.ok && opts.decode) return await opts.decode(res);
    const type = res.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
    if (type !== "application/json" && !type?.endsWith("+json")) throw new Error("Expected JSON");
    data = await res.json();
  } catch {
    throw Object.assign(new Error(t("common.unexpectedResponse")), { status: res.status });
  }
  if (!res.ok) {
    const message =
      data && typeof data === "object" && "error" in data && typeof data.error === "string"
        ? data.error
        : t("common.requestFailed");
    throw Object.assign(new Error(message), { status: res.status });
  }
  return data as T;
}

/** The browser's clock for listening stats: its zone, so older dates get their own offset, and today's offset. */
export const clock = () => ({
  tz: -new Date().getTimezoneOffset(),
  zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
});

export const qs = (o: Record<string, string | number | boolean | null | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) {
    if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  }
  const s = p.toString();
  return s ? "?" + s : "";
};

// GET replies are cached by path. React keeps the old tree while the next one suspends, so views never drop
// to a loading state.
export type ApiError = Error & { status?: number };
type Entry = {
  data?: unknown;
  error?: ApiError;
  promise?: Promise<void>;
  controller?: AbortController;
  /** Bumped when a reply would no longer belong to the entry's current viewer or request. */
  gen: number;
  dirty?: boolean;
  at: number;
  subs: Set<() => void>;
  listeningName?: string;
  refreshOnNowPlaying?: boolean;
  prefetched?: boolean;
  retryEarlyMissing?: boolean;
};
const cache = new Map<string, Entry>();
const listeningPaths = /^\/user(?:\/details|\/recent|\/top|\/report|\/report-comparison|\/library\/artist)?$/;
const listeningEntries = new Map<string, Map<string, Entry>>();
const idleLimit = 128;
const idleTtl = 5 * 60_000;
const idle = new Map<string, number>();
let evictionTimer: ReturnType<typeof setTimeout> | undefined;

const pendingNotifications = new Set<Entry>();

function notify(entry: Entry) {
  if (!entry.subs.size) return;
  const queued = pendingNotifications.size > 0;
  pendingNotifications.add(entry);
  if (queued) return;
  queueMicrotask(() => {
    startTransition(() => {
      for (const e of pendingNotifications) e.subs.forEach((f) => f());
      pendingNotifications.clear();
    });
  });
}

function indexListening(path: string, entry: Entry) {
  const url = new URL(path, location.origin);
  if (!listeningPaths.test(url.pathname)) return;
  const name = url.searchParams.get("name")?.toLowerCase();
  if (!name) return;

  entry.listeningName = name;
  entry.refreshOnNowPlaying = url.pathname === "/user" || url.pathname === "/user/recent";
  let entries = listeningEntries.get(name);
  if (!entries) {
    entries = new Map();
    listeningEntries.set(name, entries);
  }
  entries.set(path, entry);
}

function dropCached(path: string) {
  const name = cache.get(path)?.listeningName;
  cache.delete(path);
  idle.delete(path);
  if (!name) return;
  const entries = listeningEntries.get(name);
  entries?.delete(path);
  if (entries?.size === 0) listeningEntries.delete(name);
}

function evictIdle() {
  clearTimeout(evictionTimer);
  evictionTimer = undefined;
  const now = Date.now();
  for (const [path, until] of idle) {
    if (idle.size <= idleLimit && until > now) {
      evictionTimer = setTimeout(evictIdle, until - now);
      break;
    }
    dropCached(path);
  }
}

function retainIdle(path: string, entry: Entry) {
  if (entry.subs.size || entry.promise || cache.get(path) !== entry) return;
  idle.delete(path);
  idle.set(path, Date.now() + idleTtl);
  evictIdle();
}

export function canPrefetch() {
  const { connection } = navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } };
  return !connection?.saveData && connection?.effectiveType !== "2g" && connection?.effectiveType !== "slow-2g";
}

const recentArtwork = new Set<string>();
const artworkLimit = 128;

function prefetchCover(path: string, data: unknown) {
  const endpoint = path.split("?", 1)[0];
  if (endpoint !== "/artist" && endpoint !== "/album" && endpoint !== "/track") return;
  if (!canPrefetch() || !data || typeof data !== "object") return;

  const { image, artistImage } = data as { image?: unknown; artistImage?: unknown };
  const id = image ?? (endpoint !== "/artist" ? artistImage : undefined);
  if (typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id)) return;

  const cached = recentArtwork.delete(id);
  recentArtwork.add(id);
  if (cached) return;
  if (recentArtwork.size > artworkLimit) {
    const oldest = recentArtwork.values().next();
    if (!oldest.done) recentArtwork.delete(oldest.value);
  }

  const link = document.createElement("link");
  link.rel = "preload";
  link.as = "image";
  link.fetchPriority = "low";
  link.href = imageUrl(id);
  link.onload = () => link.remove();
  link.onerror = () => {
    recentArtwork.delete(id);
    link.remove();
  };
  document.head.append(link);
}

const FRESHNESS = { live: 20_000, feed: 60_000, page: 5 * 60_000 };

function freshness(path: string): number {
  const endpoint = path.split("?", 1)[0];
  if (
    endpoint === "/me" ||
    endpoint === "/notifications" ||
    endpoint === "/home/friends" ||
    endpoint.startsWith("/messages")
  )
    return FRESHNESS.live;
  if (endpoint === "/home" || endpoint.startsWith("/feed") || endpoint.startsWith("/user")) return FRESHNESS.feed;
  return FRESHNESS.page;
}

let activeRequests = 0;

function load(path: string, preloadArtwork = false): Entry {
  let entry = cache.get(path);
  if (!entry) {
    entry = { at: 0, gen: 0, subs: new Set() };
    indexListening(path, entry);
    cache.set(path, entry);
  }
  const e = entry;
  if (e.promise) return e;
  idle.delete(path);
  const gen = ++e.gen;
  const controller = new AbortController();
  e.controller = controller;
  let changed = false;
  const onData = (data: unknown) => {
    changed = !Object.is(e.data, data) || e.error !== undefined;
    e.data = data;
    e.error = undefined;
    if (preloadArtwork && !e.subs.size) prefetchCover(path, data);
  };
  // a failed refresh keeps what is on screen
  const onError = (error: ApiError) => {
    if (e.data !== undefined) return;
    changed = e.error !== error;
    e.error = error;
  };
  activeRequests++;
  const p: Promise<void> = api<unknown>(path, { signal: controller.signal })
    .then(
      (data) => {
        if (e.gen === gen) onData(data);
      },
      (error) => {
        if (e.gen === gen) onError(error);
      }
    )
    .then(() => {
      activeRequests--;
      if (e.gen !== gen) return;
      e.at = Date.now();
      e.promise = undefined;
      e.controller = undefined;
      if (changed) notify(e);
      if (e.dirty) {
        e.dirty = false;
        load(path);
      }
      retainIdle(path, e);
    });
  e.promise = p;
  return e;
}

/** Drops the request in flight and makes sure its reply can never land. */
function stale(e: Entry) {
  e.gen++;
  e.controller?.abort();
  e.controller = undefined;
  e.promise = undefined;
  e.dirty = false;
  e.at = 0;
}

const PREFETCH_LIMIT = 2;
let prefetching = 0;

export const prefetch = (path: string, options?: { artwork?: boolean }) => {
  if (!canPrefetch()) return;
  const e = cache.get(path);
  if (e?.promise) {
    retainIdle(path, e);
    return;
  }
  if (e && Date.now() - e.at <= freshness(path)) {
    retainIdle(path, e);
    return;
  }
  if (prefetching >= PREFETCH_LIMIT || activeRequests >= 4) return;
  prefetching++;
  const entry = load(path, options?.artwork);
  entry.prefetched = true;
  void entry.promise?.finally(() => {
    prefetching--;
  });
};

export function cancelPrefetch(path: string) {
  const e = cache.get(path);
  if (!e?.prefetched || !e.promise || e.subs.size) return;
  stale(e);
  dropCached(path);
}

/** The viewer changed: drop data from the old viewer at once; mounted views fetch again when they next render. */
export function invalidateAll() {
  idle.clear();
  evictIdle();
  for (const [path, e] of cache) {
    stale(e);
    e.data = undefined;
    e.error = undefined;
    if (!e.subs.size) dropCached(path);
  }
}

/** The reply at `path` is out of date; the next view of it fetches again. */
export function invalidate(path: string) {
  const e = cache.get(path);
  if (!e) return;
  stale(e);
  if (e.subs.size) load(path);
  else dropCached(path);
}

export function invalidateMatching(matches: (path: string) => boolean) {
  for (const path of cache.keys()) if (matches(path)) invalidate(path);
}

export function invalidateProfile(username: string) {
  const name = username.toLowerCase();
  for (const path of cache.keys()) {
    const [endpoint, query] = path.split("?", 2);
    if (
      endpoint === "/me" ||
      ((endpoint === "/user" || endpoint === "/user/appearance") &&
        new URLSearchParams(query).get("name")?.toLowerCase() === name)
    )
      invalidate(path);
  }
}

/** Read a cached GET. `T` is the reply type from shared/. */
export function useApi<T>(path: string | null, alongside?: string) {
  const shown = useDeferredValue(path);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const entry = shown ? cache.get(shown) : undefined;
  if (entry?.retryEarlyMissing && entry.error?.status === 404) {
    entry.retryEarlyMissing = false;
    entry.error = undefined;
  }
  if (shown && (!entry || (entry.data === undefined && entry.error === undefined))) {
    const request = load(shown).promise;
    if (shown === path && alongside && !cache.has(alongside)) {
      // A related endpoint can return 404 while the primary request is still importing the entity.
      load(alongside).retryEarlyMissing = true;
    }
    throw request;
  }
  useEffect(() => {
    if (!shown) return;
    // The entry may have been evicted (e.g. by invalidateAll or refreshListening)
    // since the last render; recreate it so subscribing can't throw.
    const e = cache.get(shown) ?? load(shown);
    e.subs.add(bump);
    idle.delete(shown);
    if (e !== entry) bump();
    scheduleSubscriptions();
    // Revisits show the cached copy at once, then refresh quietly once it is past its endpoint's freshness window.
    if (!e.promise && Date.now() - e.at > freshness(shown)) load(shown);
    return () => {
      e.subs.delete(bump);
      retainIdle(shown, e);
      scheduleSubscriptions();
    };
  }, [shown]);

  const reload = () => {
    if (!shown) return;
    const e = cache.get(shown);
    if (e?.promise) {
      e.dirty = true;
      return;
    }
    load(shown);
  };
  const setData = (data: T) => {
    if (!entry) return;
    entry.data = data;
    notify(entry);
  };
  return {
    data: (entry?.data ?? null) as T | null,
    error: entry?.data === undefined ? (entry?.error ?? null) : null,
    loading: shown !== path,
    reload,
    setData,
  };
}

type Auth = {
  me: Me | null;
  setMe: Dispatch<SetStateAction<Me | null>>;
  refresh: () => void;
};
export const AuthContext = createContext<Auth>({ me: null, setMe: () => {}, refresh: () => {} });
export const useAuth = () => useContext(AuthContext);

export function mergeProfile(viewer: Me | null, user: ProfileSaved["user"]) {
  return (current: Me | null) =>
    current &&
    current.id === user.id &&
    current.id === viewer?.id &&
    current.impersonating?.by === viewer.impersonating?.by
      ? { ...current, ...user }
      : current;
}

export { enc, dec, artistUrl, albumUrl, trackUrl, userUrl, tagUrl } from "../shared/paths";
export const { artistTitle, journalTitle, releaseTitle, searchTitle, tagTitle, TITLES, userTitle } = titles(
  (key, params) => t(`common.${key}`, params)
);
export const imageUrl = (id: string, size: "large" | "small" = "large") =>
  `/api/image/${id}${size === "small" ? "?s=small" : ""}`;

// The clipboard API only exists on https pages, so plain http falls back to a selected text field.
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall back below
  }
  const t = document.createElement("textarea");
  t.value = text;
  t.setAttribute("readonly", "");
  t.style.position = "fixed";
  t.style.opacity = "0";
  document.body.appendChild(t);
  t.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    t.remove();
  }
}

function localizedFormatter<T>(create: (language: ReturnType<typeof locale>) => T) {
  let cached: { language: ReturnType<typeof locale>; formatter: T } | undefined;
  return () => {
    const language = locale();
    if (!cached || cached.language !== language) cached = { language, formatter: create(language) };
    return cached.formatter;
  };
}

const numberFormatter = localizedFormatter((language) => new Intl.NumberFormat(language));
const compactFormatter = localizedFormatter(
  (language) => new Intl.NumberFormat(language, { notation: "compact", maximumFractionDigits: 1 })
);
const relativeFormatter = localizedFormatter((language) => new Intl.RelativeTimeFormat(language));

export const num = (n: number | undefined | null) => numberFormatter().format(n ?? 0);
export const short = (n: number | undefined | null) => compactFormatter().format(n ?? 0);
export const dur = (sec: number) => {
  if (sec <= 0) return "";
  return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
};
export function ago(ts: number) {
  const d = Date.now() / 1000 - ts;
  if (d < 60) return t("common.justNow");
  if (d < 3600) return relativeFormatter().format(-Math.floor(d / 60), "minute");
  if (d < 86400) return relativeFormatter().format(-Math.floor(d / 3600), "hour");
  if (d < 86400 * 7) return relativeFormatter().format(-Math.floor(d / 86400), "day");
  return dateTime(ts);
}
const DATE_OPTS: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" };
const dateFormatter = localizedFormatter((language) => new Intl.DateTimeFormat(language, DATE_OPTS));
const monthFormatter = localizedFormatter((language) => new Intl.DateTimeFormat(language, { month: "short" }));
const dateTimeFormatter = localizedFormatter(
  (language) => new Intl.DateTimeFormat(language, { ...DATE_OPTS, hour: "2-digit", minute: "2-digit" })
);
export const date = (ts: number, opts?: Intl.DateTimeFormatOptions) => {
  const value = new Date(ts * 1000);
  if (opts || Number.isNaN(value.getTime())) return value.toLocaleDateString(locale(), opts ?? DATE_OPTS);
  return dateFormatter().format(value);
};
// Noon keeps a bare date from shifting a day in any timezone; year-only dates pass through.
export const releaseDate = (d: string) => (d.length > 4 ? date(Date.parse(d + "T12:00:00") / 1000) : d);
export const dateTime = (ts: number) => {
  const value = new Date(ts * 1000);
  if (Number.isNaN(value.getTime())) return value.toLocaleString(locale());
  return dateTimeFormatter().format(value);
};
export const dateMonth = (ts: number) => {
  const value = new Date(ts * 1000);
  if (Number.isNaN(value.getTime())) return value.toLocaleDateString(locale());
  return monthFormatter().format(value);
};
type EventWhen = { startsAt: number; timezone: string | null; timeKnown: boolean };
/** In the venue's own time zone, which is the time on the ticket. */
export const eventTime = (e: EventWhen, opts: Intl.DateTimeFormatOptions = DATE_OPTS) => {
  const time: Intl.DateTimeFormatOptions = e.timeKnown
    ? { hour: "2-digit", minute: "2-digit", timeZoneName: "short" }
    : {};
  return new Date(e.startsAt * 1000).toLocaleString(locale(), { ...opts, ...time, timeZone: e.timezone ?? undefined });
};

export const periods = (): [string, string][] => [
  ["7day", t("common.last7Days")],
  ["1month", t("common.last30Days")],
  ["3month", t("common.last90Days")],
  ["6month", t("common.last180Days")],
  ["12month", t("common.last365Days")],
  ["overall", t("common.allTime")],
];

export function useParam(name: string, def = ""): [string, (v: string) => void] {
  const [sp, setSp] = useSearchParams();
  const set = (v: string) =>
    setSp(
      (prev) => {
        const n = new URLSearchParams(prev);
        if (v && v !== def) n.set(name, v);
        else n.delete(name);
        if (name !== "page") n.delete("page");
        return n;
      },
      { preventScrollReset: true }
    );
  return [sp.get(name) || def, set];
}

export function useTitle(title: string | null | undefined) {
  const { pathname } = useLocation();
  useEffect(() => {
    if (title) document.title = fullTitle(title);
  }, [pathname, title]);
}

// One WebSocket per tab while signed in or viewing listening data.
export type LiveEvent =
  | DmEvent
  | ListeningEvent
  | FollowingListeningEvent
  | NotificationEvent
  | { t: "open"; again: boolean };
type Outgoing = DmClientMessage | ListenMessage | ListenFollowingMessage | { t: "ping" };
const liveListeners = new Set<(e: LiveEvent) => void>();
let sock: WebSocket | null = null;
let liveWanted = false;
let liveIdentity = 0;
let liveTries = 0;
let liveTimer: ReturnType<typeof setTimeout> | undefined;
let livePing: ReturnType<typeof setInterval> | undefined;
let subscriptionTimer: ReturnType<typeof setTimeout> | undefined;
let listeningNames: string[] = [];
let selfNowPlaying: SelfNowPlayingEvent | null = null;
let nowPlayingTimer: ReturnType<typeof setTimeout> | undefined;
const nowPlayingListeners = new Set<() => void>();

function setSelfNowPlaying(event: SelfNowPlayingEvent | null) {
  clearTimeout(nowPlayingTimer);
  const remaining = event?.expiresAt ? event.expiresAt * 1000 - Date.now() : 0;
  selfNowPlaying = remaining > 0 ? event : null;
  if (remaining > 0) nowPlayingTimer = setTimeout(() => setSelfNowPlaying(null), remaining);
  for (const listener of nowPlayingListeners) listener();
}

function subscribeNowPlaying(listener: () => void) {
  nowPlayingListeners.add(listener);
  return () => {
    nowPlayingListeners.delete(listener);
  };
}

export function useSelfNowPlaying(userId: number) {
  return useSyncExternalStore(
    subscribeNowPlaying,
    () => selfNowPlaying?.userId === userId && (selfNowPlaying.expiresAt ?? 0) * 1000 > Date.now()
  );
}
let followingListeningSubscribers = 0;

function scheduleSubscriptions() {
  clearTimeout(subscriptionTimer);
  subscriptionTimer = setTimeout(() => {
    const names: string[] = [];
    for (const [name, entries] of listeningEntries) {
      for (const entry of entries.values()) {
        if (!entry.subs.size) continue;
        names.push(name);
        break;
      }
    }
    const next = names.sort().slice(0, 8);
    if (JSON.stringify(next) === JSON.stringify(listeningNames)) return;
    listeningNames = next;
    liveSend({ t: "listen", names: listeningNames });
    reconcileLive();
  }, 0);
}

const pendingListening = new Map<string, ListeningEvent["change"]>();
let listeningTimer: ReturnType<typeof setTimeout> | undefined;

function refreshListeningEntries(name: string, change: ListeningEvent["change"]) {
  const entries = listeningEntries.get(name);
  if (!entries) return;
  for (const [path, entry] of entries) {
    if (change === "nowplaying" && !entry.refreshOnNowPlaying) continue;
    if (!entry.subs.size) invalidate(path);
    else if (entry.promise) entry.dirty = true;
    else load(path);
  }
}

export function refreshListening(name: string, change: ListeningEvent["change"] = "scrobbles") {
  const key = name.toLowerCase();
  if (pendingListening.get(key) !== "scrobbles") pendingListening.set(key, change);
  if (listeningTimer) return;
  listeningTimer = setTimeout(() => {
    listeningTimer = undefined;
    const changes = new Map(pendingListening);
    pendingListening.clear();
    for (const [name, change] of changes) refreshListeningEntries(name, change);
  }, 150);
}

function reconcileLive() {
  clearInterval(livePing);
  if (liveWanted || listeningNames.length) {
    liveOpen();
    livePing = setInterval(() => liveSend({ t: "ping" }), 50_000);
  } else {
    clearTimeout(liveTimer);
    const previous = sock;
    sock = null;
    previous?.close();
    liveTries = 0;
  }
}

const liveEmit = (e: LiveEvent) => {
  for (const l of [...liveListeners]) {
    try {
      l(e);
    } catch (err) {
      console.error(err);
    }
  }
};

function liveOpen() {
  clearTimeout(liveTimer);
  if ((!liveWanted && !listeningNames.length) || sock) return;
  const s = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/ws`);
  sock = s;
  s.onopen = () => {
    if (sock !== s) return;
    const again = liveTries > 0;
    liveTries = 0;
    liveSend({ t: "listen", names: listeningNames });
    if (followingListeningSubscribers) liveSend({ t: "listen-following", on: true });
    liveEmit({ t: "open", again });
  };
  s.onmessage = (ev) => {
    if (sock !== s) return;
    let m: unknown;
    try {
      m = JSON.parse(String(ev.data));
    } catch {
      return;
    }
    if (m && typeof m === "object" && "t" in m && typeof m.t === "string") {
      if (m.t === "self-now-playing") {
        if (
          liveIdentity &&
          "userId" in m &&
          m.userId === liveIdentity &&
          "expiresAt" in m &&
          (m.expiresAt === null || (typeof m.expiresAt === "number" && Number.isSafeInteger(m.expiresAt)))
        )
          setSelfNowPlaying({ t: m.t, userId: liveIdentity, expiresAt: m.expiresAt });
        return;
      }
      if (
        m.t === "listening" &&
        "name" in m &&
        typeof m.name === "string" &&
        "change" in m &&
        (m.change === "scrobbles" || m.change === "nowplaying")
      )
        refreshListening(m.name, m.change);
      liveEmit(m as LiveEvent);
    }
  };
  s.onclose = () => {
    if (sock !== s) return;
    sock = null;
    if (!liveWanted && !listeningNames.length) return;
    const backoff = Math.min(60_000, 1000 * 2 ** liveTries++) + Math.random() * 500;
    liveTimer = setTimeout(liveOpen, backoff);
  };
}

export function liveConnect(on: boolean, identity = 0) {
  if (on !== liveWanted || identity !== liveIdentity) {
    const previous = sock;
    sock = null;
    previous?.close();
    setSelfNowPlaying(null);
  }
  liveWanted = on;
  liveIdentity = identity;
  reconcileLive();
}

export const liveSend = (m: Outgoing) => {
  if (sock?.readyState === WebSocket.OPEN) sock.send(JSON.stringify(m));
};

export function useLive(fn: (e: LiveEvent) => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const l = (e: LiveEvent) => ref.current(e);
    liveListeners.add(l);
    return () => {
      liveListeners.delete(l);
    };
  }, []);
}

export function useFollowingListening(refresh: () => void) {
  useLive((event) => {
    if (event.t === "following-listening") refresh();
  });
  useEffect(() => {
    if (++followingListeningSubscribers === 1) liveSend({ t: "listen-following", on: true });
    return () => {
      if (--followingListeningSubscribers === 0) liveSend({ t: "listen-following", on: false });
    };
  }, []);
}

/** Change a cached API reply in place. Does nothing when that reply isn't cached. */
export function mutate<T>(path: string, fn: (data: T) => T) {
  const e = cache.get(path);
  if (!e || e.data === undefined) return;
  e.data = fn(e.data as T);
  e.at = Date.now();
  notify(e);
}
