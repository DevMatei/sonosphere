import { findItem, resolveTrack, type TrackNames, type TrackRef } from "../catalog/repo";
import { clockOf, localDay, midnight, type Zone } from "../time";
import { billing } from "../catalog/billing";
import { correct } from "../corrections/service";
import { bad } from "../http";
import { tr, type ErrorKey } from "../i18n";
import type { Locale } from "../../shared/i18n/core";
import { saveRecordingMbids, tracksOfRecordings } from "../listenbrainz/repo";
import { clean, norm, now } from "../util";
import * as Sentry from "@sentry/bun";
import * as mbdb from "../metadata/mbdb";
import { coverNowPlaying } from "../metadata/service";
import * as repo from "./repo";
import { listeningChanged } from "../realtime";
import { weigh } from "./suspicion";
import type { ImportRow } from "../../shared/imports";
import {
  type Blasts,
  daysBetween,
  type EditScope,
  type ListeningStats,
  MILESTONES,
  type Milestones,
  type Report,
  type ReportType,
  type ScrobbleResult,
  streaks,
} from "../../shared/listening";

/** Nothing about it has been checked yet. */
export type ScrobbleInput = {
  artist?: unknown;
  track?: unknown;
  album?: unknown;
  timestamp?: unknown;
  duration?: unknown;
  /** MusicBrainz's id for the artist, which tells apart artists of one name. */
  artistMbid?: string | null;
};

export const OLDEST = 946684800;

const UPLOAD = /^(.+?)\s+[-–—]\s+(.+)$/;
const uploads = new Map<string, { artist: string; track: string } | null>();

/**
 * A video scrobbled under the channel that uploaded it ("HEMERA", "Jane Remover - Dooo it!"), or with the artist
 * repeated in the title, goes to the artist named in the title when MusicBrainz knows that song and not the one as sent.
 */
export async function unscramble(artist: string, track: string): Promise<{ artist: string; track: string } | null> {
  const m = UPLOAD.exec(track);
  if (!m || !mbdb.mbdbOn) return null;
  const key = `${norm(artist)}\n${norm(track)}`;
  if (uploads.has(key)) return uploads.get(key)!;
  if (!mbdb.available()) return null;
  let found: { artist: string; track: string } | null = null;
  try {
    const real = await mbdb.recorded(m[1]!, m[2]!);
    if (real && !(await mbdb.recorded(artist, track))) found = { artist: real.artist, track: real.title };
  } catch (e) {
    if (mbdb.isConnectionError(e)) mbdb.pause(e);
    else {
      console.error("unscramble:", e);
      Sentry.captureException(e);
    }
    return null;
  }
  if (uploads.size >= 5000) uploads.clear();
  uploads.set(key, found);
  return found;
}

/** The names after community corrections, or null when artist or track is missing. */
export async function names(input: ScrobbleInput): Promise<TrackNames | null> {
  let artist = clean(input.artist);
  let track = clean(input.track);
  if (!artist || !track) return null;
  const sent = artist;
  const moved = await unscramble(artist, track);
  if (moved) ({ artist, track } = moved);
  const fixed = correct(artist, track, clean(input.album));
  const billed = await billing(fixed.artist, fixed.track);
  // the id was for the name as sent
  const artistMbid = norm(billed.artist) === norm(sent) ? input.artistMbid : null;
  const sentDuration = Number(input.duration);
  const duration =
    Number.isFinite(sentDuration) && sentDuration > 0 && sentDuration <= 86_400 ? Math.round(sentDuration) : 0;
  return { ...fixed, ...billed, duration, artistMbid };
}

export async function resolve(input: ScrobbleInput): Promise<TrackRef | null> {
  const n = await names(input);
  return n && resolveTrack(n);
}

/** One result per input, in order. */
export async function scrobbleMany(
  userId: number,
  inputs: ScrobbleInput[],
  source = "web",
  locale: Locale = "en"
): Promise<ScrobbleResult[]> {
  const refused = (key: ErrorKey, trackId?: number) => ({
    accepted: false as const,
    reason: tr(locale, `errors.${key}`),
    trackId,
  });
  const checked = [];
  const prepared = new Map<string, TrackNames | null>();
  for (const input of inputs) {
    const ts = Math.floor(Number(input.timestamp) || now());
    if (ts > now() + 3600) checked.push(refused("timestampInFuture"));
    else if (ts < OLDEST) checked.push(refused("timestampTooOld"));
    else {
      const key = JSON.stringify([
        clean(input.artist),
        clean(input.track),
        clean(input.album),
        Number(input.duration) || 0,
        input.artistMbid,
      ]);
      let n = prepared.get(key);
      if (n === undefined) {
        n = await names(input);
        prepared.set(key, n);
      }
      checked.push(n ? { ...n, playedAt: ts } : refused("artistTrackRequired"));
    }
  }
  const filed = await repo.recordScrobbles(
    userId,
    checked.filter((c) => "playedAt" in c),
    source
  );
  if (filed.some((r) => r.inserted)) listeningChanged(userId, "scrobbles");
  if (source !== "import") {
    const plays = checked.filter((c) => "playedAt" in c);
    await weigh(
      userId,
      filed.flatMap((r, j) => (r.inserted ? [{ id: r.id!, playedAt: plays[j]!.playedAt }] : []))
    );
  }
  let i = 0;
  return checked.map((c) => {
    if (!("playedAt" in c)) return c;
    const r = filed[i++]!;
    if (!r.inserted) return refused("duplicateScrobble", r.trackId);
    return { accepted: true as const, id: r.id!, artistId: r.artistId, trackId: r.trackId, albumId: r.albumId };
  });
}

/** False when artist or track is missing. */
export async function setNowPlaying(userId: number, input: ScrobbleInput): Promise<TrackRef | null> {
  const ref = await resolve(input);
  if (!ref) return null;
  const sent = Math.round(Number(input.duration));
  const seconds = (sent > 0 && sent <= 86400 && sent) || (await findItem("track", ref.trackId))?.duration || 240;
  await repo.saveNowPlaying(userId, ref, seconds);
  listeningChanged(userId, "nowplaying");
  coverNowPlaying(userId, ref.trackId);
  return ref;
}

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * One week (Monday to Sunday), calendar month or calendar year in the listener's time zone. `offset` counts back from the
 * current one.
 */
export async function report(userId: number, type: ReportType, offset: number, z: Zone, viewerId = 0): Promise<Report> {
  const localNow = localDay(z);
  let start: number;
  let end: number;
  let prevStart: number;
  let keys: string[];
  let labels: string[];
  const days = (from: number, n: number) =>
    Array.from({ length: n }, (_, i) => new Date((from + i * 86400) * 1000).toISOString().slice(0, 10));
  if (type === "week") {
    const dow = (localNow.getUTCDay() + 6) % 7;
    const [y, m, d] = [localNow.getUTCFullYear(), localNow.getUTCMonth(), localNow.getUTCDate() - dow - 7 * offset];
    const monday = Date.UTC(y, m, d) / 1000;
    start = midnight(z, y, m, d);
    end = midnight(z, y, m, d + 7);
    prevStart = midnight(z, y, m, d - 7);
    keys = days(monday, 7);
    labels = DAYS;
  } else if (type === "month") {
    const y = localNow.getUTCFullYear();
    const m = localNow.getUTCMonth() - offset;
    const first = Date.UTC(y, m, 1) / 1000;
    const next = Date.UTC(y, m + 1, 1) / 1000;
    start = midnight(z, y, m, 1);
    end = midnight(z, y, m + 1, 1);
    prevStart = midnight(z, y, m - 1, 1);
    keys = days(first, Math.round((next - first) / 86400));
    labels = keys.map((k) => String(Number(k.slice(8))));
  } else if (type === "year") {
    const y = localNow.getUTCFullYear() - offset;
    start = midnight(z, y, 0, 1);
    end = midnight(z, y + 1, 0, 1);
    prevStart = midnight(z, y - 1, 0, 1);
    keys = Array.from({ length: 12 }, (_, i) => `${y}-${String(i + 1).padStart(2, "0")}`);
    labels = MONTHS;
  } else {
    start = Math.min((await repo.firstPlayedAt(userId)) ?? now(), now());
    end = now() + 1;
    prevStart = start;
    const first = localDay(z, start);
    const months =
      (localNow.getUTCFullYear() - first.getUTCFullYear()) * 12 + localNow.getUTCMonth() - first.getUTCMonth() + 1;
    keys = Array.from({ length: months }, (_, i) =>
      new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + i, 1)).toISOString().slice(0, 7)
    );
    labels = keys;
  }
  const cur: repo.Scope = { userId, from: start, to: end, viewerId };
  const prev: repo.Scope = { userId, from: prevStart, to: start };
  const clock = await clockOf(z);
  const [bucketRows, hourRows, fresh, totals, previous, listeningSeconds, topArtists, topAlbums, topTracks, tags] =
    await Promise.all([
      repo.series(cur, type === "year" || type === "all" ? "month" : "day", clock),
      repo.series(cur, "hour", clock),
      repo.newArtists(userId, start, end),
      repo.counts(cur),
      type === "all"
        ? Promise.resolve({ playcount: 0, artists: 0, albums: 0, tracks: 0, listeners: 0 })
        : repo.counts(prev),
      repo.listeningSeconds(userId, start, end),
      repo.topArtists(cur, 10),
      repo.topAlbums(cur, 10),
      repo.topTracks(cur, 10),
      repo.playedTags(userId, start, end),
    ]);
  const buckets = new Map(bucketRows.map((r) => [String(r.k), r.c]));
  const hours = new Map(hourRows.map((r) => [Number(r.k), r.c]));
  return {
    type,
    offset: type === "all" ? 0 : offset,
    start,
    end,
    totals,
    previous,
    listeningSeconds,
    buckets: keys.map((k, i) => ({ key: k, label: labels[i], count: buckets.get(k) || 0 })),
    clock: Array.from({ length: 24 }, (_, h) => ({ hour: h, count: hours.get(h) || 0 })),
    topArtists: topArtists.items,
    topAlbums: topAlbums.items,
    topTracks: topTracks.items,
    newArtists: { count: fresh.length, items: fresh.slice(0, 6) },
    tags,
  };
}

/** Days in a row with a scrobble, up to today or yesterday in the viewer's time zone. */
export async function currentStreak(userId: number, z: Zone): Promise<number> {
  const today = localDay(z).toISOString().slice(0, 10);
  const first = await repo.firstScrobble(userId);
  const oldestSpan = first ? Math.ceil((now() - first) / 86_400) + 2 : 64;
  // most streaks are short, so look back a little and widen only while the run reaches the window's edge
  for (let span = 64; ; span *= 4) {
    const rows = await repo.series({ userId, from: now() - span * 86400 }, "day", await clockOf(z));
    const dates = rows.map((r) => String(r.k));
    const latest = dates.at(-1);
    if (!latest || daysBetween(latest, today) > 1) return 0;
    const { last } = streaks(dates);
    if (last < span - 1 || span >= oldestSpan) return last;
  }
}

/** Daily scrobbles for one calendar year plus all-time streaks, in the listener's time zone. */
export async function stats(userId: number, offset: number, z: Zone, viewerId = 0): Promise<ListeningStats> {
  const localNow = localDay(z);
  const today = localNow.toISOString().slice(0, 10);
  const year = localNow.getUTCFullYear() - offset;
  const scope: repo.Scope = {
    userId,
    viewerId,
    from: midnight(z, year, 0, 1),
    to: midnight(z, year + 1, 0, 1),
  };
  const clock = await clockOf(z);
  // Pad the UTC bounds so a shifted or repeated local midnight can't drop a play.
  const dayScope = {
    userId,
    from: Date.UTC(year, 0, 0) / 1000,
    to: Date.UTC(year + 1, 0, 2) / 1000,
  };
  const [rows, summary] = await Promise.all([repo.series(dayScope, "day", clock), repo.streakSummary(userId, clock)]);
  const days = rows.map((r) => ({ date: String(r.k), count: r.c })).filter((d) => d.date.startsWith(`${year}-`));
  const plays = days.reduce((sum, d) => sum + d.count, 0);
  const top = plays ? (await repo.topArtists(scope, 10)).items : [];
  return {
    year,
    firstYear: summary.firstYear ?? localNow.getUTCFullYear(),
    today,
    days,
    activeDays: summary.activeDays,
    longestStreak: { days: summary.longestDays, end: summary.longestEnd },
    currentStreak: summary.lastEnd && daysBetween(summary.lastEnd, today) <= 1 ? summary.lastDays : 0,
    topShare: plays ? Math.min(1, top.reduce((sum, a) => sum + a.playcount, 0) / plays) : 0,
  };
}

export async function milestones(userId: number, viewerId = 0): Promise<Milestones> {
  const scope = { userId, viewerId };
  const [{ total }, firsts] = await Promise.all([repo.recent(scope, 1, 0, true), repo.firstPlays(userId, viewerId)]);
  const items = await repo.milestonePlays(
    userId,
    MILESTONES.filter((n) => n <= total),
    viewerId
  );
  return {
    total,
    items: items.sort((a, b) => b.n - a.n),
    next: MILESTONES.find((n) => n > total) ?? null,
    firsts,
  };
}

const DAY = 86400;
const isoDay = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

/** The same week in each earlier year, centred on today minus `offset` weeks. */
export async function blasts(userId: number, offset: number, z: Zone, viewerId = 0): Promise<Blasts> {
  const centre = localDay(z, now() - offset * 7 * DAY);
  const firstPlay = await repo.firstScrobble(userId);
  const firstYear = firstPlay ? localDay(z, firstPlay).getUTCFullYear() : centre.getUTCFullYear();
  const years = [];
  for (let year = centre.getUTCFullYear() - 1; year >= firstYear; year--) years.push(year);
  const [m, d] = [centre.getUTCMonth(), centre.getUTCDate()];
  const results: Blasts["years"] = [];
  const batchSize = 4;
  for (let i = 0; i < years.length; i += batchSize) {
    const batch = await Promise.all(
      years.slice(i, i + batchSize).map(async (year) => {
        const scope: repo.Scope = {
          userId,
          viewerId,
          from: midnight(z, year, m, d - 3),
          to: midnight(z, year, m, d + 4),
        };
        const playcount = await repo.playcount(scope);
        if (!playcount) return null;

        const [topArtists, topTracks] = await Promise.all([
          repo.topArtistsWithoutTotal(scope, 5),
          repo.topTracksWithoutTotal(scope, 5),
        ]);
        const mid = Date.UTC(year, m, d) / 1000;
        return { year, from: isoDay(mid - 3 * DAY), to: isoDay(mid + 3 * DAY), playcount, topArtists, topTracks };
      })
    );
    results.push(...batch.filter((year) => year !== null));
  }
  return { date: isoDay(centre.getTime() / 1000), years: results };
}

/** Keeps an album only when one is named. */
export async function editScrobble(id: number, input: ScrobbleInput): Promise<void> {
  const ref = (await resolve(input)) ?? bad("artistTrackRequired");
  const albumId = clean(input.album) ? ref.albumId : null;
  if (!(await repo.refileScrobble(id, { ...ref, albumId }))) bad("alreadyTrackScrobbledSameTime");
}

/** Names are used as typed (no community corrections). Returns how many plays changed. */
export async function editScrobbles(src: repo.Scrobble, scope: EditScope, input: ScrobbleInput): Promise<number> {
  if (scope === "album" && !src.albumId) bad("scrobbleNoAlbumEdit");
  const artist = clean(input.artist) || bad("artistRequired");
  const track = clean(input.track);
  const album = clean(input.album);
  if (scope === "track" && !track) bad("trackRequired");
  return repo.refileScrobbles(src, { scope, artist, track, album });
}

/** Returns how many were newly loved. */
export async function importLoved(userId: number, list: unknown[]): Promise<number> {
  const entries: { artist: string; track: string; lovedAt: number }[] = [];
  for (const item of list) {
    const t: { artist?: unknown; track?: unknown; timestamp?: unknown } =
      typeof item === "object" && item !== null ? item : {};
    const artist = clean(t.artist);
    const track = clean(t.track);
    if (!artist || !track) continue;
    const ts = Math.floor(Number(t.timestamp));
    const fixed = correct(artist, track);
    entries.push({ artist: fixed.artist, track: fixed.track, lovedAt: ts > OLDEST && ts <= now() ? ts : now() });
  }
  return repo.loveTracks(userId, entries);
}

export async function importListenBrainz(
  userId: number,
  rows: ImportRow[]
): Promise<{ accepted: number; latest: number }> {
  const plays = rows.filter((r) => !r.score);
  let accepted = 0;
  let latest = 0;
  if (plays.length) {
    const results = await scrobbleMany(userId, plays, "import");
    const pairs: { mbid: string; trackId: number }[] = [];
    for (const [i, r] of results.entries()) {
      const play = plays[i]!;
      if (r.accepted) latest = Math.max(latest, play.timestamp ?? 0);
      if (r.trackId && play.recordingMbid) pairs.push({ mbid: play.recordingMbid, trackId: r.trackId });
    }
    await saveRecordingMbids(pairs);
    accepted += results.filter((r) => r.accepted).length;
  }
  // Feedback names only a recording MBID, so a love can only be restored when that recording was imported above.
  // A -1 score is a dislike; there is nowhere to store it, so it is left out.
  const loves = rows.filter((r) => r.score === 1 && r.recordingMbid);
  if (loves.length) accepted += await importFeedback(userId, loves);
  return { accepted, latest };
}

async function importFeedback(userId: number, rows: ImportRow[]): Promise<number> {
  const found = await tracksOfRecordings(rows.map((r) => r.recordingMbid!));
  const entries: { trackId: number; lovedAt: number }[] = [];
  for (const r of rows) {
    const trackId = found.get(r.recordingMbid!);
    if (!trackId) continue;
    const ts = Math.floor(Number(r.timestamp));
    entries.push({ trackId, lovedAt: ts > OLDEST && ts <= now() ? ts : now() });
  }
  return entries.length ? repo.loveTracksByIds(userId, entries) : 0;
}
