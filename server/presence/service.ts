// Shows the listener's now-playing on their Discord profile through headless sessions.
// Ported from BrookenRecord/studio-activity (plugin/src/PresenceManager/createPresenceManager.luau).
import * as Sentry from "@sentry/bun";
import { SITE_URL } from "../mail";
import { logger } from "../../shared/log";
import { onListeningChange } from "../realtime";
import { exclusive, publish, setJson, subscribe, takeJson, tryGetJson, trySetJson } from "../kv";
import { digest, now, rid } from "../util";
import { seal, unseal } from "../seal";
import { discordIdOf } from "../discord/repo";
import { bad, fail, limit } from "../http";
import * as api from "./api";
import * as repo from "./repo";
import type {
  PresencePreferences,
  PresencePreferencesPatch,
  PresenceStatus,
  PresenceToggle,
} from "../../shared/discord";
import { artistUrl, trackUrl } from "../../shared/paths";

const log = logger("presence");

export const enabled = () => !!api.CLIENT_ID && !!process.env.DISCORD_CLIENT_SECRET;
export const linkedDiscord = async (userId: number): Promise<boolean> =>
  !!((await discordIdOf(userId)) ?? (await repo.findLinkStatus(userId))?.discordId);

const REDIRECT_URI = `${SITE_URL}/api/discord/presence/callback`;
const STATE_LIFE = 10 * 60;
const APP_TOKEN_LIFE = 3600_000;
// Discord drops a headless session after 20 minutes without an update
const SESSION_LIFE = 20 * 60_000;
const HEARTBEAT_EVERY = 15 * 60_000;
// an unchanged session only needs refreshing before Discord's 20 minute idle drop
const KEEPALIVE_MAX_AGE = (SESSION_LIFE - HEARTBEAT_EVERY - 60_000) / 1000;
const SYNC_DEBOUNCE = 1500;
const SYNC_LEASE = 30_000;
const MAX_RETRIES = 3;
const REFRESH_BUFFER = 3600;
const APP_NAME = "Sonosphere";
const ASSET_NAME = "sonosphere";
const LOGO_URL = `${SITE_URL}/pwa/icon-512.png`;
const TEXT_LIMIT = 128;

const sessionKey = (userId: number) => `presence-session:${userId}`;
type Session = {
  token: string;
  trackId: number;
  startedAt: number;
  endAt: number;
  activityHash: string;
  refreshedAt: number;
};
type PendingSync = { at: number; keepAlive: boolean };

class Cooldown extends Error {
  constructor(readonly retryAfter: number) {
    super("Discord presence is rate limited");
  }
}

let active = false;
let cooldownUntil = 0;
let logo: Promise<string> | undefined;
const pendingSyncs = new Map<number, PendingSync>();
const expiries = new Map<number, number>();
const chains = new Map<number, Promise<void>>();
let syncingDuringSweep: Set<number> | undefined;
let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
let nextDeadline = Infinity;

function notify(userId: number) {
  publish("presence", JSON.stringify({ userId })).catch((e) =>
    log.warn("could not notify presence change", { userId, error: e })
  );
}

subscribe("presence", (raw) => {
  if (!active) return;
  try {
    const m = JSON.parse(raw) as { userId?: unknown };
    if (typeof m.userId === "number") schedule(m.userId);
  } catch (e) {
    log.debug("ignored malformed presence message", { error: e });
  }
});
onListeningChange((userId) => {
  if (active) schedule(userId);
});

function schedule(userId: number) {
  const at = performance.now() + SYNC_DEBOUNCE;
  pendingSyncs.set(userId, { at, keepAlive: false });
  wakeAt(at);
}

function scheduleCooldown(userId: number, retryAfter: number, keepAlive: boolean) {
  const at = performance.now() + Math.max(retryAfter, 1) * 1000;
  const pending = pendingSyncs.get(userId);
  if (pending && pending.at <= at) return;
  pendingSyncs.set(userId, { at, keepAlive });
  wakeAt(at);
}

function scheduleExpiry(userId: number, endAt: number) {
  const remaining = endAt * 1000 - Date.now();
  if (active && remaining > 0) {
    const at = performance.now() + remaining;
    expiries.set(userId, at);
    wakeAt(at);
    return;
  }
  expiries.delete(userId);
}

function wakeAt(at: number) {
  if (!active || at >= nextDeadline) return;
  clearTimeout(deadlineTimer);
  nextDeadline = at;
  const delay = Math.max(0, Math.min(2_147_483_647, Math.ceil(at - performance.now())));
  deadlineTimer = setTimeout(sweepDeadlines, delay);
}

function sweepDeadlines() {
  deadlineTimer = undefined;
  nextDeadline = Infinity;
  const time = performance.now();
  let earliest = Infinity;
  for (const [userId, pending] of pendingSyncs) {
    if (pending.at > time) {
      earliest = Math.min(earliest, pending.at);
      continue;
    }
    pendingSyncs.delete(userId);
    enqueue(userId, () => sync(userId, pending.keepAlive));
  }
  for (const [userId, deadline] of expiries) {
    if (deadline > time) {
      earliest = Math.min(earliest, deadline);
      continue;
    }
    expiries.delete(userId);
    enqueue(userId, () => sync(userId));
  }
  wakeAt(earliest);
}

// one API conversation per listener at a time, so a heartbeat cannot overwrite a fresher sync;
// the lease shards the same listener across replicas during handoffs and restarts
function enqueue(userId: number, job: () => Promise<void>) {
  syncingDuringSweep?.add(userId);
  const prev = chains.get(userId) ?? Promise.resolve();
  const leased = () => exclusive(`presence-sync:${userId}`, SYNC_LEASE, job).then(() => {});
  const next = prev.then(leased, leased);
  chains.set(userId, next);
  const done = () => {
    if (chains.get(userId) === next) chains.delete(userId);
  };
  next.then(done, done);
}

async function retry<T>(fn: () => Promise<api.Result<T>>, ambiguous = true): Promise<api.Result<T>> {
  let backoff = 1000;
  for (let attempt = 1; ; attempt++) {
    const wait = cooldownUntil - Date.now();
    if (wait > 0) throw new Cooldown(wait / 1000);
    const r = await fn();
    if (r.ok || r.error.type === "unauthorized" || attempt === MAX_RETRIES) return r;
    if (r.error.type === "rate_limited") {
      cooldownUntil = Math.max(cooldownUntil, Date.now() + r.error.retryAfter * 1000);
      throw new Cooldown(r.error.retryAfter);
    }
    if (!ambiguous && r.error.type !== "application_not_cached") return r;
    const asked = r.error.type === "application_not_cached" ? r.error.retryAfter * 1000 : 0;
    await Bun.sleep(Math.max(asked, backoff));
    backoff *= 2;
  }
}

async function accessToken(link: repo.Link): Promise<string> {
  const current = unseal(link.accessToken);
  if (current && link.expiresAt > now() + REFRESH_BUFFER) return current;
  const refresh = unseal(link.refreshToken);
  if (!refresh) throw new api.Revoked("no refresh token stored");
  const t = await api.refresh(refresh);
  link.accessToken = seal(t.access);
  link.expiresAt = now() + t.expiresIn;
  if (t.refresh) link.refreshToken = seal(t.refresh);
  await repo.updateLink(link.userId, {
    accessToken: link.accessToken,
    refreshToken: link.refreshToken,
    expiresAt: link.expiresAt,
  });
  return t.access;
}

async function markBroken(userId: number) {
  expiries.delete(userId);
  await repo.updateLink(userId, { broken: true });
  log.warn("Discord link needs to be connected again", { userId });
}

function logoImage(): Promise<string> {
  return (logo ??= api.assets().then(
    (assets) => assets.find((a) => a.name === ASSET_NAME)?.id ?? LOGO_URL,
    () => LOGO_URL
  ));
}

const activityText = (s: string, max = TEXT_LIMIT) => s.slice(0, max).toWellFormed();

const ACTIVITY_TYPES: Record<PresencePreferences["activityType"], number> = {
  listening: 2,
  playing: 0,
  watching: 3,
  scrobbling: 4,
  custom: 4,
};

async function activityOf(
  p: repo.PlayingLink["playing"],
  startedAt: number,
  prefs: PresencePreferences
): Promise<api.Activity> {
  const custom = prefs.activityType === "custom" || prefs.activityType === "scrobbling";

  const a: api.Activity = {
    type: ACTIVITY_TYPES[prefs.activityType],
    name: custom ? "Custom Status" : APP_NAME,
    application_id: api.CLIENT_ID,
    platform: "desktop",
    timestamps: {
      start: String(startedAt * 1000),
      end: p.duration > 0 ? String((startedAt + p.duration) * 1000) : undefined,
    },
  };

  if (custom) {
    a.details = prefs.details === "artist" ? activityText(p.artist) : activityText(p.title);
    a.state = activityText(
      prefs.activityType === "scrobbling" ? "Scrobbling to Sonosphere" : prefs.customStatus.trim() || APP_NAME
    );
  } else if (prefs.details === "artist") a.details = activityText(p.artist);
  else if (prefs.details === "track") a.details = activityText(p.title);
  else if (prefs.layout === "inline") {
    const separator = " · ";
    const room = TEXT_LIMIT - separator.length;
    const artist = activityText(p.artist, Math.max(Math.floor(room / 2), room - p.title.length));
    a.details = `${activityText(p.title, room - artist.length)}${separator}${artist}`;
  } else {
    a.details = activityText(p.title);
    a.state = activityText(p.artist);
  }

  const cover = prefs.image === "album" && p.image ? `${SITE_URL}/api/image/${p.image}` : undefined;
  const icon = prefs.branding || prefs.image === "logo" ? await logoImage() : undefined;
  if (cover) {
    a.assets = {
      large_image: cover,
      large_text: prefs.details === "trackArtist" && p.album ? activityText(p.album) : undefined,
      small_image: icon,
      small_text: icon ? APP_NAME : undefined,
    };
  } else if (icon) a.assets = { large_image: icon, large_text: APP_NAME };

  if (prefs.branding) {
    const artistOnly = prefs.details === "artist";
    const url = `${SITE_URL}${artistOnly ? artistUrl(p.artist) : trackUrl(p.artist, p.title)}`;
    const fallback = artistOnly ? SITE_URL : `${SITE_URL}/api/short/t/${p.trackId.toString(36)}`;
    a.buttons = [{ label: APP_NAME, url: url.length <= 512 ? url : fallback }];
  }
  return a;
}

async function dropSession(userId: number, link: repo.Link | null, session: Session) {
  pendingSyncs.delete(userId);
  expiries.delete(userId);
  await takeJson(sessionKey(userId));
  // without a working grant there is no way to delete; the session expires on its own
  if (!link || link.broken) return;
  try {
    const access = await accessToken(link);
    await retry(() => api.deleteSession(access, session.token));
  } catch (e) {
    if (e instanceof Cooldown) throw e;
    if (!(e instanceof api.Revoked)) log.warn("could not delete Discord presence session", { userId, error: e });
  }
}

/** Reconciles the headless session with what is playing now. `keepAlive` also refreshes an unchanged track. */
async function sync(userId: number, keepAlive = false, snapshot?: repo.PlayingLink) {
  try {
    await reconcile(userId, keepAlive, snapshot);
  } catch (e) {
    if (!(e instanceof Cooldown)) throw e;
    scheduleCooldown(userId, e.retryAfter, keepAlive);
  }
}

async function reconcile(userId: number, keepAlive: boolean, snapshot?: repo.PlayingLink) {
  const current = snapshot ?? (await repo.playingLink(userId))[0];
  const stored = await tryGetJson<Session>(sessionKey(userId));
  if (!stored.ok && !stored.value) return;
  const session = stored.value;

  if (!current) {
    scheduleExpiry(userId, 0);
    if (session) await dropSession(userId, await repo.findLink(userId), session);
    return;
  }
  const { link, playing } = current;
  // now-playing rows are rewritten while the same track keeps playing: anchor the timer to when it first appeared
  const sameTrack = !!session && session.trackId === playing.trackId;
  const startedAt = sameTrack ? session.startedAt : playing.startedAt;
  const activity = await activityOf(playing, startedAt, link);
  const next = {
    trackId: playing.trackId,
    startedAt,
    endAt: startedAt + (playing.duration > 0 ? playing.duration : SESSION_LIFE / 1000),
    activityHash: digest(JSON.stringify(activity)),
  };
  if (next.endAt <= now()) {
    scheduleExpiry(userId, 0);
    if (session) await dropSession(userId, link, session);
    return;
  }
  scheduleExpiry(userId, next.endAt);
  if (sameTrack && session.endAt === next.endAt && session.activityHash === next.activityHash) {
    if (!keepAlive || session.refreshedAt + KEEPALIVE_MAX_AGE > now()) return;
  }

  let access: string;
  try {
    access = await accessToken(link);
  } catch (e) {
    if (e instanceof api.Revoked) {
      expiries.delete(userId);
      await takeJson(sessionKey(userId));
      await markBroken(userId);
    } else log.error("could not refresh Discord presence credentials", { userId, error: e });
    return;
  }
  if (session) {
    const r = await retry(() => api.updateSession(access, session.token, activity));
    if (r.ok) {
      await setJson(sessionKey(userId), { ...next, refreshedAt: now(), token: r.value.token }, SESSION_LIFE);
      scheduleExpiry(userId, next.endAt);
      return;
    }
    await takeJson(sessionKey(userId));
    if (r.error.type === "unauthorized") {
      await markBroken(userId);
      return;
    }
    // the session went stale: start a new one below
  }
  // A lost reply may still have created a session, so only retry outcomes that prove none was made.
  const r = await retry(() => api.createSession(access, activity), false);
  if (r.ok) {
    await setJson(sessionKey(userId), { ...next, refreshedAt: now(), token: r.value.token }, SESSION_LIFE);
    scheduleExpiry(userId, next.endAt);
  } else if (r.error.type === "unauthorized") await markBroken(userId);
}

const appStateKey = (token: string) => `presence-app:${digest(token)}`;

export async function offerFromApp(token: string, discordId: string): Promise<boolean> {
  return enabled() && (await trySetJson(appStateKey(token), discordId, APP_TOKEN_LIFE));
}

export async function connectFromApp(userId: number, token: string): Promise<string | null> {
  if (!enabled()) return null;
  try {
    const discordId = await takeJson<string>(appStateKey(token));
    if (!discordId) return null;
    const [linked, current] = await Promise.all([discordIdOf(userId), repo.findLinkStatus(userId)]);
    if ((linked && linked !== discordId) || (current && current.discordId !== discordId)) {
      return "/settings/applications?presence=mismatch";
    }
    if (current && !current.broken) return null;
    return await connectUrl(userId, discordId);
  } catch (e) {
    log.warn("could not start Discord presence after app approval", { userId, error: e });
    return "/settings/applications?presence=failed";
  }
}

type ConnectState = { userId: number; discordId?: string };

export async function connectUrl(userId: number, discordId?: string): Promise<string> {
  await limit(`presence-connect:${userId}`, 10, 3600);
  const state = rid(16);
  if (!(await trySetJson(`presence-state:${state}`, { userId, discordId }, STATE_LIFE * 1000))) {
    fail(503, "authTemporarilyUnavailable");
  }
  const q = new URLSearchParams({
    client_id: api.CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: api.SCOPE,
    state,
  });
  return `https://discord.com/oauth2/authorize?${q}`;
}

export type Outcome = "connected" | "denied" | "expired" | "failed" | "mismatch";

export async function finishConnect(viewerId: number | null, q: URLSearchParams): Promise<Outcome> {
  const pending = await takeJson<ConnectState>(`presence-state:${q.get("state") || ""}`);
  if (!pending || pending.userId !== viewerId) return "expired";
  if (q.get("error") || !q.get("code")) return "denied";
  try {
    const t = await api.exchangeCode(q.get("code")!, REDIRECT_URI);
    const who = await api.me(t.access);
    const linked = await discordIdOf(pending.userId);
    const expected = pending.discordId ?? linked ?? (await repo.findLinkStatus(pending.userId))?.discordId;
    if (who.id !== expected || (linked && linked !== who.id)) return "mismatch";
    const saved = await repo.saveLink(
      {
        userId: pending.userId,
        discordId: who.id,
        name: who.globalName || who.username,
        accessToken: seal(t.access),
        refreshToken: seal(t.refresh),
        expiresAt: now() + t.expiresIn,
        // A bot relink can repair the grant without changing the listener's on/off setting.
        on: pending.discordId ? undefined : true,
        broken: false,
        createdAt: now(),
      },
      !!pending.discordId
    );
    if (!saved) return "mismatch";
    notify(pending.userId);
    return "connected";
  } catch (e) {
    log.error("Discord presence connect failed", { userId: pending.userId, error: e });
    Sentry.captureException(e);
    return "failed";
  }
}

function presenceStatus(linked: boolean, link: repo.LinkStatus | null): PresenceStatus {
  return {
    enabled: true,
    linked: linked || !!link,
    link: link
      ? {
          name: link.name,
          on: link.on,
          broken: link.broken,
          since: link.createdAt,
          image: link.image === "logo" ? "logo" : "album",
          details: link.details,
          layout: link.layout,
          branding: link.branding,
          activityType: link.activityType,
          customStatus: link.customStatus,
        }
      : null,
  };
}

export async function status(userId: number): Promise<PresenceStatus> {
  if (!enabled()) return { enabled: false };
  const [discordId, link] = await Promise.all([discordIdOf(userId), repo.findLinkStatus(userId)]);
  return presenceStatus(!!discordId, link);
}

export async function updateSettings(
  userId: number,
  patch: PresencePreferencesPatch | PresenceToggle
): Promise<PresenceStatus> {
  const link = await repo.updateLink(userId, patch);
  if (!link) bad("isntConnected");
  notify(userId);
  return presenceStatus(!!(await discordIdOf(userId)), link);
}

export async function disconnect(userId: number): Promise<void> {
  const link = await repo.findLink(userId);
  const session = await takeJson<Session>(sessionKey(userId));
  await repo.dropLink(userId);
  scheduleExpiry(userId, 0);
  notify(userId);
  if (!link) return;
  if (session)
    await dropSession(userId, link, session).catch((e) => {
      if (!(e instanceof Cooldown)) throw e;
    });
  const access = unseal(link.accessToken);
  const refresh = unseal(link.refreshToken);
  if (access) await api.revoke(access).catch((e) => log.warn("could not revoke Discord access", { userId, error: e }));
  if (refresh)
    await api.revoke(refresh).catch((e) => log.warn("could not revoke Discord refresh token", { userId, error: e }));
}

const g = globalThis as {
  __spinPresence?: ReturnType<typeof setInterval>;
  __spinPresenceRun?: object;
  __spinPresenceHold?: Promise<void>;
  __spinPresenceStop?: () => void;
};

let running = false;

async function sweep(keepAlive: boolean, run: object | undefined) {
  if (syncingDuringSweep) return;
  const busy = new Set(chains.keys());
  syncingDuringSweep = busy;
  try {
    const rows = await repo.playingLinks();
    if (g.__spinPresenceRun !== run) return;
    const idle = new Set(expiries.keys());
    for (const row of rows) {
      const { userId } = row.link;
      idle.delete(userId);
      // A sync that ran while the query was in flight may have changed playback or credentials.
      const snapshot = busy.has(userId) ? undefined : row;
      enqueue(userId, () => sync(userId, keepAlive, snapshot));
    }
    for (const userId of idle) enqueue(userId, () => sync(userId));
  } catch (e) {
    log.error("Discord presence sweep failed", { error: e });
  } finally {
    syncingDuringSweep = undefined;
  }
}

async function hold() {
  if (running || !enabled()) return;
  running = true;
  const run = g.__spinPresenceRun;
  const { promise: stopping, resolve: stop } = Promise.withResolvers<void>();
  g.__spinPresenceStop = stop;
  active = true;
  const beat = setInterval(() => sweep(true, run), HEARTBEAT_EVERY);
  const held = (async () => {
    try {
      // resume whatever is playing right away, without waiting for the next play event
      await sweep(false, run);
      await stopping;
    } catch (e) {
      log.error("Discord presence loop failed", { error: e });
      Sentry.captureException(e);
    } finally {
      active = false;
      clearInterval(beat);
      clearTimeout(deadlineTimer);
      deadlineTimer = undefined;
      nextDeadline = Infinity;
      pendingSyncs.clear();
      expiries.clear();
      running = false;
      if (g.__spinPresenceStop === stop) g.__spinPresenceStop = undefined;
    }
  })();
  g.__spinPresenceHold = held;
  await held;
}

export function startPresence() {
  if (!enabled()) return;
  clearInterval(g.__spinPresence);
  // a new run token winds down the previous hold, including one left by a hot reload
  g.__spinPresenceRun = {};
  g.__spinPresenceStop?.();
  const previous = g.__spinPresenceHold;
  if (previous) void previous.then(hold);
  else void hold();
  g.__spinPresence = setInterval(() => void hold(), 15_000);
}
