// Logs plays from the "Listening to" status of members of the Sonosphere Discord who opted in. It catches what
// players without a scrobbler send to Discord, such as YouTube Music through PreMiD.
import * as Sentry from "@sentry/bun";
import { clearNowPlaying } from "../listening/repo";
import { scrobbleMany, setNowPlaying } from "../listening/service";
import { exclusive, getJson, setJson } from "../kv";
import * as repo from "./repo";
import { watch, type Activity, type Presence } from "./gateway";
import { logger } from "../../shared/log";
import type { DiscordStatus } from "../../shared/discord";

const log = logger("discord");

export const GUILD_ID = "1573635846580736042";
export const TOKEN = process.env.DISCORD_BOT_TOKEN || "";
const OWN_APP = process.env.DISCORD_CLIENT_ID || "";
export const API = "https://discord.com/api/v10";
const LISTENING = 2;
const REFRESH_RETRY_MS = 5000;
const MEMBER_FOR = 5 * 60_000;
const KEEP_MEMBERSHIP_FOR = 24 * 60 * 60_000;
// Other scrobblers usually send the same play around when it ends, so plays are filed a little later and dropped if
// one already arrived.
const SETTLE_MS = 90_000;
const SAME_PLAY_WITHIN = 4 * 60;
const REPLAY_WITHIN = 20_000;

type Heard = {
  key: string;
  app: string;
  artist: string;
  track: string;
  album: string;
  start: number | null;
  duration: number;
  timed: boolean;
};
type Listen = Heard & { startedAt: number; played: number; lastAt: number; paused: boolean; nowPlaying: number | null };

const loose = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

// Spotify lists every artist split by "; ", and some Apple Music helpers write "by Artist".
function artistOf(app: string, state: string): string {
  const first = app === "Spotify" ? state.split("; ")[0]! : state;
  return first.replace(/^by /, "").trim();
}

function heard(activities: Activity[], spotify: boolean): Heard | null {
  for (const a of activities) {
    if (a.type !== LISTENING || !a.details?.trim() || !a.state?.trim()) continue;
    if (spotify && a.name === "Spotify") continue;
    // our own rich presence would otherwise be logged back into the listener's history
    if (OWN_APP && a.application_id === OWN_APP) continue;
    const artist = artistOf(a.name, a.state);
    const track = a.details.trim();
    if (!artist) continue;
    const { start, end } = a.timestamps ?? {};
    return {
      key: loose(`${a.name}|${artist}|${track}`),
      app: a.name,
      artist,
      track,
      album: a.assets?.large_text?.trim() ?? "",
      start: start ?? null,
      duration: start && end && end > start ? Math.round((end - start) / 1000) : 0,
      timed: !!(start || end),
    };
  }
  return null;
}

const members = new Map<string, repo.Watched>();
const membersByUser = new Map<number, repo.Watched>();
const listening = new Map<number, Listen>();

async function refresh(userIds?: number[]) {
  const rows = await repo.watched(userIds);
  const updated = new Map(rows.map((member) => [member.userId, member]));
  for (const userId of userIds ?? membersByUser.keys()) {
    const previous = membersByUser.get(userId);
    if (!previous || previous.discordId === updated.get(userId)?.discordId) continue;
    membersByUser.delete(userId);
    if (members.get(previous.discordId) === previous) members.delete(previous.discordId);
    const l = listening.get(userId);
    if (l) drop(userId, l);
  }
  for (const member of rows) {
    members.set(member.discordId, member);
    membersByUser.set(member.userId, member);
  }
}

function begin(userId: number, h: Heard, t: number) {
  const l: Listen = {
    ...h,
    startedAt: Math.floor((h.start ?? t) / 1000),
    played: h.start ? Math.max(0, t - h.start) : 0,
    lastAt: t,
    paused: false,
    nowPlaying: null,
  };
  listening.set(userId, l);
  setNowPlaying(userId, { artist: l.artist, track: l.track, album: l.album, duration: l.duration })
    .then((ref) => {
      if (ref) l.nowPlaying = ref.trackId;
    })
    .catch((e) => log.error("Could not set now playing", { userId, error: e }));
}

// Last.fm's rule: half the track or four minutes, whichever comes first, and nothing under 30 seconds.
const enough = (l: Listen) =>
  (l.duration === 0 || l.duration > 30) && l.played >= Math.min(240, (l.duration || 480) / 2) * 1000;

// Credits differ between apps ("A" here, "A & B" from another scrobbler), so one containing the other is the same act.
function sameArtist(sent: string | null, artist: string) {
  if (!sent) return true;
  const a = loose(sent);
  const b = loose(artist);
  return a.includes(b) || b.includes(a);
}

async function file(userId: number, l: Listen) {
  // the switch may have been turned off while the play was settling
  if (!(await repo.findOptin(userId))) return;
  const sent = await repo.sentAround(userId, l.startedAt, SAME_PLAY_WITHIN);
  if (sent.some((s) => s.track && loose(s.track) === loose(l.track) && sameArtist(s.artist, l.artist))) return;
  const [r] = await scrobbleMany(
    userId,
    [{ artist: l.artist, track: l.track, album: l.album, duration: l.duration, timestamp: l.startedAt }],
    "discord"
  );
  if (r?.accepted) await repo.counted(userId);
}

function drop(userId: number, l: Listen) {
  listening.delete(userId);
  if (l.nowPlaying)
    clearNowPlaying(userId, l.nowPlaying).catch((e) =>
      log.error("Could not clear now playing", { userId, trackId: l.nowPlaying, error: e })
    );
}

function finish(userId: number, l: Listen) {
  drop(userId, l);
  if (!enough(l)) return;
  setTimeout(() => {
    file(userId, l).catch((e) => {
      log.error("Could not file play", { userId, artist: l.artist, track: l.track, error: e });
      Sentry.captureException(e);
    });
  }, SETTLE_MS);
}

// A player that dated the track and then stops dating it has paused, so that stretch does not count as listening.
function seen(p: Presence) {
  const member = members.get(p.userId);
  if (!member) return;
  const t = Date.now();
  const h = heard(p.activities, member.spotify);
  const l = listening.get(member.userId);
  if (l) {
    if (!l.paused) l.played += t - l.lastAt;
    l.lastAt = t;
    // Back near the start after a counted listen is the track playing again; resuming a pause keeps the position.
    const replayed =
      h?.key === l.key &&
      !!h.start &&
      t - h.start < REPLAY_WITHIN &&
      h.start - (l.start ?? 0) > REPLAY_WITHIN &&
      enough(l);
    if (h?.key === l.key && !replayed) {
      l.paused = l.timed && !h.timed;
      l.timed ||= h.timed;
      l.duration ||= h.duration;
      l.start = h.start ?? l.start;
      return;
    }
    finish(member.userId, l);
  }
  if (h) begin(member.userId, h, t);
}

// After a fresh connection Discord lists everyone online; anyone missing went quiet while the bot was away.
function everyone(all: Presence[]) {
  const present = new Set(all.map((p) => members.get(p.userId)?.userId));
  for (const [userId, l] of listening) if (!present.has(userId)) finish(userId, l);
  all.forEach(seen);
}

export async function status(userId: number): Promise<DiscordStatus> {
  if (!TOKEN) return { enabled: false };
  const [discordId, optin] = await Promise.all([repo.discordIdOf(userId), repo.findOptin(userId)]);
  return {
    enabled: true,
    linked: !!discordId,
    inServer: !!discordId && (await inServer(discordId)),
    on: !!optin,
    lastPlayAt: optin?.lastPlayAt ?? null,
  };
}

const membershipLookups = new Map<string, Promise<boolean>>();

async function inServer(discordId: string): Promise<boolean> {
  const key = `discord-member:${discordId}`;
  const cached = await getJson<{ in: boolean; refreshAt?: number }>(key);
  if (cached && (cached.refreshAt ?? Infinity) > Date.now()) return cached.in;

  let lookup = membershipLookups.get(discordId);
  if (!lookup) {
    lookup = lookupMembership(discordId, key).finally(() => membershipLookups.delete(discordId));
    membershipLookups.set(discordId, lookup);
    if (cached) lookup.catch((e) => log.error("Could not refresh Discord membership", { discordId, error: e }));
  }
  return cached ? cached.in : lookup;
}

async function lookupMembership(discordId: string, key: string): Promise<boolean> {
  const res = await fetch(`${API}/guilds/${GUILD_ID}/members/${discordId}`, {
    headers: { Authorization: `Bot ${TOKEN}` },
    signal: AbortSignal.timeout(8000),
  });
  await res.body?.cancel();
  if (!res.ok && res.status !== 404) throw new Error(`Discord member lookup answered ${res.status}`);
  await setJson(key, { in: res.ok, refreshAt: Date.now() + MEMBER_FOR }, KEEP_MEMBERSHIP_FOR);
  return res.ok;
}

export async function toggle(userId: number, on: boolean): Promise<DiscordStatus> {
  await repo.setOptin(userId, on);
  return status(userId);
}

async function watchMembers() {
  const changed = new Set<number>();
  let full = true;
  let active = false;
  let stopping = false;
  let loading: Promise<void> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;

  async function reload() {
    try {
      while (full || changed.size) {
        const userIds = full ? undefined : [...changed];
        full = false;
        changed.clear();
        await refresh(userIds);
      }
    } catch (error) {
      if (stopping) return;
      if (!active) throw error;
      log.error("Could not refresh Discord members", { error });
      retry = setTimeout(() => {
        retry = undefined;
        invalidate();
      }, REFRESH_RETRY_MS);
    } finally {
      loading = undefined;
    }
  }

  function invalidate(userId?: number) {
    if (stopping) return;
    if (userId === undefined) full = true;
    else changed.add(userId);
    if (active && !loading && !retry) loading = reload();
  }

  const { unlisten } = await repo.listenWatched(invalidate, invalidate);
  try {
    await (loading = reload());
    active = true;
    if (full || changed.size) loading = reload();
    await watch(TOKEN, GUILD_ID, { presence: seen, everyone });
  } finally {
    stopping = true;
    clearTimeout(retry);
    full = false;
    changed.clear();
    try {
      await loading;
    } finally {
      await unlisten();
    }
  }
}

let running = false;
async function hold() {
  if (running) return;
  running = true;
  try {
    // only one process may hold the connection, or every play would be logged twice
    await exclusive("discord-presence", 60_000, watchMembers);
  } catch (e) {
    log.error("Discord bot stopped", { error: e });
    Sentry.captureException(e);
  } finally {
    running = false;
  }
}

export function startDiscord() {
  if (!TOKEN) return;
  const g = globalThis as { __spinDiscord?: ReturnType<typeof setInterval> };
  clearInterval(g.__spinDiscord);
  hold();
  g.__spinDiscord = setInterval(hold, 30_000);
}
