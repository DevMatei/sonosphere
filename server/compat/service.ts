import { timingSafeEqual } from "node:crypto";
import { findAlbum, findArtist, findItem, findTag, findTrack, hasLoved } from "../catalog/repo";
import { correct, mbidOfAlbum, mbidOfArtist } from "../corrections/service";
import { coarse, range } from "../listening/period";
import { counts, nowPlaying, recentWithArt, setLoved, top } from "../listening/repo";
import { resolve, scrobbleMany, setNowPlaying, type ScrobbleInput } from "../listening/service";
import { feedback, similarArtists, similarTracks } from "../recommend/service";
import { newReleases } from "../releases/service";
import { wantCovers } from "../metadata/wanted";
import { confirmed } from "../guards";
import { fail as refuse, limit } from "../http";
import { addTags, myTags, relatedTags, removeTag, taggerCount, taggingCount, topTags } from "../tags/repo";
import { namesFrom } from "../tags/service";
import { limit as trustLimit } from "../trust/service";
import { contributionLimit } from "../../shared/access";
import { findById, findByName, followingCount, lovedCount, type User } from "../users/repo";
import { like, now, norm, rid } from "../util";
import { canSeeCharts } from "../users/service";
import { bump, exclusive, getJson, setJson } from "../kv";
import { loginKey, passwordMatches } from "../auth/service";
import { loginBanned } from "../auth/ips";
import { tr } from "../i18n";
import { latestWiki } from "../wiki/repo";
import { countryCode, countryName } from "../../shared/countries";
import type { NewRelease } from "../../shared/releases";
import * as repo from "./repo";
import { requiresApp } from "./access";

export class ApiError extends Error {
  constructor(
    public code: number,
    message: string
  ) {
    super(message);
  }
}

function fail(code: number, message: string): never {
  throw new ApiError(code, message);
}

const appOf = (c: Call): repo.App =>
  c.app ?? fail(10, "Invalid API key - You must be granted a valid key by this service");

// A JSON body can put anything in the parameters, so nothing is assumed to be a string.
export type Params = Record<string, unknown>;
export type Reply = Record<string, unknown>;
type Page = { limit: number; page: number; offset: number };
type Call = { p: Params; origin: string; ip: string; app: repo.App | null; pg: Page };
type Method = (c: Call) => Promise<Reply>;

function text(v: unknown): string {
  if (!v) return "";
  if (typeof v === "string") return v;
  throw new TypeError("Expected a text parameter");
}

// Numbers match the stored key with the same digits.
const key = (v: unknown): string => (typeof v === "number" && v ? String(v) : text(v));

function page(p: Params, def = 50, max = 1000): Page {
  const limit = Math.min(max, Math.max(1, Math.floor(Number(p.limit)) || def));
  const pg = Math.max(1, Math.floor(Number(p.page)) || 1);
  return { limit, page: pg, offset: (pg - 1) * limit };
}

function period(p: Params, name: unknown = p.period): [number, number] {
  const query = new URLSearchParams({
    period: String(name || "overall"),
    from: String(p.from || ""),
    to: String(p.to || ""),
  });
  return range(query);
}

const UNSIGNED = ["format", "callback", "api_sig"];

function signed(c: Call): void {
  const app = appOf(c);
  const base = Object.keys(c.p)
    .filter((k) => !UNSIGNED.includes(k))
    .sort()
    .map((k) => k + String(c.p[k]))
    .join("");
  const signature = String(c.p.api_sig || "").toLowerCase();
  if (signature.length !== 32 || /[^0-9a-f]/.test(signature)) fail(13, "Invalid method signature supplied");
  if (!timingSafeEqual(Bun.MD5.hash(base + app.secret), Buffer.from(signature, "hex"))) {
    fail(13, "Invalid method signature supplied");
  }
}

async function session(c: Call): Promise<User> {
  signed(c);
  const user =
    (await repo.sessionUser(key(c.p.sk), appOf(c).id))?.user ?? fail(9, "Invalid session key - Please re-authenticate");
  const method = String(c.p.method).toLowerCase();
  const permission =
    method.endsWith(".addtags") || method.endsWith(".removetag")
      ? "tags.manage"
      : ["track.scrobble", "track.updatenowplaying", "track.love", "track.unlove"].includes(method)
        ? "listening.write"
        : null;
  if (permission) {
    const { accessFor } = await import("../access/service");
    const access = await accessFor(user.id);
    if (!access.owner && !access.permissions.includes(permission)) fail(6, "Permission denied");
    return { ...user, access };
  }
  return user;
}

async function newSession(c: Call, userId: number): Promise<Reply> {
  const sk = rid(16);
  await repo.createSession(sk, appOf(c).id, userId);
  const user = await findById(userId);
  if (!user) throw new Error("Session created for a user who does not exist");
  return { session: { name: user.username, key: sk, subscriber: 0 } };
}

const artistOf = async (p: Params) =>
  (await findArtist(text(p.artist))) ?? fail(6, "The artist you supplied could not be found");
const trackOf = async (p: Params) => (await findTrack(text(p.artist), text(p.track))) ?? fail(6, "Track not found");
const albumOf = async (p: Params) => (await findAlbum(text(p.artist), text(p.album))) ?? fail(6, "Album not found");
type FoundTag = NonNullable<Awaited<ReturnType<typeof findTag>>>;
const foundTags = new Map<string, { tag: FoundTag | null; until: number }>();

async function tagOf(p: Params): Promise<FoundTag> {
  const name = text(p.tag);
  const key = norm(name);
  const hit = foundTags.get(key);
  if (hit && hit.until > Date.now()) return hit.tag ?? fail(6, "Tag not found");
  const tag = await findTag(name);
  if (foundTags.size >= 500) foundTags.clear();
  foundTags.set(key, { tag, until: Date.now() + SHAPE_TTL });
  return tag ?? fail(6, "Tag not found");
}

async function userOf(name: unknown, fallback?: User): Promise<User> {
  const u = name ? await findByName(text(name)) : fallback;
  return u && !u.banned ? u : fail(6, "User not found");
}

// An empty chart for someone who keeps their listening private, or undefined when it may be read.
const shut = (u: User, me?: User) => (listeningOpen(u, me) ? undefined : { items: [], total: 0 });
const forUser = (u: User, r: [number, number]) => (u.hideRecent ? coarse(r) : r);

const listeningOpen = (u: User, me: User | undefined) => u.id === me?.id || (!u.banned && canSeeCharts(u, null));

// As in the main search, % and _ are plain characters.
// A single character matches most of the catalogue, so it only finds exact names.
function searchFor(v: unknown): string {
  const q = norm(text(v)) || fail(6, "Invalid parameters - Your request is missing a required parameter");
  const pattern = like(q);
  return q.length < 2 ? pattern.slice(1, -1) : pattern;
}

const enc = (s: string) => encodeURIComponent(s).replace(/%20/g, "+");

function img(id: string | null, origin: string) {
  return ["small", "medium", "large", "extralarge"].map((size) => {
    const small = size === "small" || size === "medium" ? "?s=small" : "";
    return { "#text": id ? `${origin}/api/image/${id}${small}` : "", size };
  });
}

const attr = (extra: Record<string, string>, pg: Page, total: number) => ({
  ...extra,
  page: String(pg.page),
  perPage: String(pg.limit),
  totalPages: String(Math.ceil(total / pg.limit)),
  total: String(total),
});

const ranked = <T extends object>(items: T[], pg: Page) =>
  items.map((x, i) => ({ ...x, "@attr": { rank: String(pg.offset + i + 1) } }));

// e.g. "20 Nov 2026, 10:23"
const shortDate = (seconds: number) => new Date(seconds * 1000).toUTCString().slice(5, 22);
const longDate = (seconds: number) => new Date(seconds * 1000).toUTCString();

type ArtistRow = { name: string; image: string | null; playcount?: number; listeners?: number };
type TrackRow = {
  title: string;
  duration: number;
  artist: string;
  image: string | null;
  playcount?: number;
  listeners?: number;
};
type AlbumRow = { title: string; artist: string; image: string | null; playcount?: number };
type PlayRow = { title: string; artist: string; album: string | null; image: string | null };

const artistUrl = (c: Call, artist: string) => `${c.origin}/music/${enc(artist)}`;
const trackUrl = (c: Call, artist: string, title: string) => `${c.origin}/music/${enc(artist)}/_/${enc(title)}`;
const albumUrl = (c: Call, artist: string, title: string) => `${c.origin}/music/${enc(artist)}/${enc(title)}`;
const tagUrl = (c: Call, name: string) => `${c.origin}/tag/${enc(name)}`;
const userUrl = (c: Call, username: string) => `${c.origin}/user/${username}`;

const artistShape = (c: Call) => (a: ArtistRow) => ({
  name: a.name,
  playcount: String(a.playcount ?? 0),
  listeners: String(a.listeners ?? 0),
  mbid: "",
  url: artistUrl(c, a.name),
  image: img(a.image, c.origin),
});

const trackShape = (c: Call) => (t: TrackRow) => ({
  name: t.title,
  duration: String(t.duration || 0),
  playcount: String(t.playcount ?? 0),
  listeners: String(t.listeners ?? 0),
  mbid: "",
  url: trackUrl(c, t.artist, t.title),
  artist: { name: t.artist, mbid: "", url: artistUrl(c, t.artist) },
  image: img(t.image, c.origin),
});

const albumShape = (c: Call) => (a: AlbumRow) => ({
  name: a.title,
  playcount: String(a.playcount ?? 0),
  mbid: "",
  url: albumUrl(c, a.artist, a.title),
  artist: { name: a.artist, mbid: "", url: artistUrl(c, a.artist) },
  image: img(a.image, c.origin),
});

const playShape = (c: Call, t: PlayRow, when: Reply) => ({
  artist: { "#text": t.artist, mbid: "" },
  name: t.title,
  album: { "#text": t.album || "", mbid: "" },
  mbid: "",
  streamable: "0",
  url: trackUrl(c, t.artist, t.title),
  image: img(t.image, c.origin),
  // always empty, but clients expect the element
  loved: undefined,
  ...when,
});

const GEO_TTL = 15 * 60_000;
const SHAPE_TTL = 60_000;

const CACHE_WAIT = 250;
const CACHE_POLL = 25;

const loading = new Map<string, Promise<unknown>>();

async function cached<T>(key: string, load: () => Promise<T>, ttl = GEO_TTL): Promise<T> {
  const hit = await getJson<T>(key);
  if (hit) return hit;
  const pending = loading.get(key) as Promise<T> | undefined;
  if (pending) return pending;
  const loadOnce = async (): Promise<T> => {
    const fresh = await exclusive(`compat:cache:${key}`, 5000, async () => {
      const again = await getJson<T>(key);
      if (again) return again;
      const value = await load();
      await setJson(key, value, ttl);
      return value;
    });
    if (fresh !== null) return fresh;
    for (let waited = 0; waited < CACHE_WAIT; waited += CACHE_POLL) {
      await Bun.sleep(CACHE_POLL);
      const value = await getJson<T>(key);
      if (value) return value;
    }
    return load();
  };
  const started = loadOnce().finally(() => loading.delete(key));
  loading.set(key, started);
  return started;
}

type CountScope = { userId?: number; artistId?: number; albumId?: number; trackId?: number };

const countKey = (s: CountScope) => [s.userId, s.artistId, s.albumId, s.trackId].map((v) => v ?? "").join(":");

function countsFor(s: CountScope) {
  return cached(`compat:counts:${countKey(s)}`, () => counts(s), SHAPE_TTL);
}

async function tagsShape(c: Call, type: string, id: number) {
  const rows = await cached(`compat:tags:${type}:${id}`, () => topTags(type, id, 50), SHAPE_TTL);
  return { tag: rows.map((t) => ({ name: t.name, count: t.count, url: tagUrl(c, t.name) })) };
}

function wikiShape(wiki: { content: string; createdAt: number } | null) {
  if (!wiki) return undefined;
  return { published: longDate(wiki.createdAt), summary: wiki.content.slice(0, 300), content: wiki.content };
}

const echoed = (v: unknown) => ({ "#text": v || "", corrected: "0" });

async function tagMutation(c: Call, type: string, id: number, remove: boolean): Promise<Reply> {
  const u = await session(c);
  if (remove) {
    await removeTag(u.id, type, id, text(c.p.tag));
    return {};
  }
  if (u.suspended) refuse(403, "accountSuspendedFromPosting");
  confirmed(u);
  const hourly = contributionLimit(u, "tagLimit");
  await trustLimit(u, `tag:${u.id}`, hourly, 3600, "tooManyTagEdits");
  await addTags(u.id, type, id, namesFrom(c.p.tags));
  return {};
}

function searchResults(query: unknown, matches: Reply) {
  return { ...matches, "@attr": { for: query || "" } };
}

const WEEK = 7 * 86400;
const FIRST_WEEK = 1108296000;

function lastWeekEnd(at = now()): number {
  const d = new Date(at * 1000);
  const noon = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12) / 1000 - d.getUTCDay() * 86400;
  return noon > at ? noon - WEEK : noon;
}

function weekRange(p: Params): [number, number] {
  if (p.from !== undefined && p.to !== undefined) {
    const from = Number(p.from);
    const to = Number(p.to);
    if (Number.isFinite(from) && Number.isFinite(to) && from < to) return [from, to];
  }
  const end = lastWeekEnd();
  return [end - WEEK, end];
}

function weeks(): Reply[] {
  const end = lastWeekEnd();
  const chart: Reply[] = [];
  for (let from = FIRST_WEEK; from + WEEK <= end; from += WEEK) {
    chart.push({ "#text": "", from: String(from), to: String(from + WEEK) });
  }
  return chart;
}

function countryOf(p: Params): { name: string; code: string } {
  const raw = text(p.country);
  if (!raw) fail(6, "country param required");
  const code = countryCode(raw);
  if (!code) fail(6, "country param invalid");
  return { name: countryName(raw), code };
}

function artistInfo(artistId: number) {
  return cached(
    `compat:artist-info:${artistId}`,
    async () => {
      const [totals, wiki] = await Promise.all([countsFor({ artistId }), latestWiki("artist", artistId)]);
      return { totals, wiki };
    },
    SHAPE_TTL
  );
}

async function artistUserStats(username: unknown, artistId: number, me: User | undefined) {
  if (!username) return {};
  const listener = await userOf(username);
  if (!listeningOpen(listener, me)) return {};
  const theirs = await countsFor({ artistId, userId: listener.id });
  return { userplaycount: String(theirs.playcount) };
}

const tagsOpen = async (c: Call, u: User) => listeningOpen(u, c.p.sk ? await session(c) : undefined);

async function tagUser(c: Call): Promise<number | undefined> {
  if (!c.p.user)
    return c.p.sk
      ? (await session(c)).id
      : fail(6, "Invalid parameters - Your request is missing a required parameter");
  const u = await userOf(c.p.user);
  return (await tagsOpen(c, u)) ? u.id : undefined;
}

async function itemTags(c: Call, type: string, id: number, attrs: Record<string, string>): Promise<Reply> {
  const uid = await tagUser(c);
  const names = [...(await myTags(uid, type, id))].sort((a, b) => a.localeCompare(b));
  return { tags: { tag: names.map((name) => ({ name, url: tagUrl(c, name) })), "@attr": attrs } };
}

// One scrobble as artist/track/..., or a batch as artist[0]/track[0]/... up to 50.
export function scrobbleInputs(p: Params): ScrobbleInput[] {
  const idx =
    p.artist !== undefined
      ? [""]
      : Array.from({ length: 50 }, (_, i) => `[${i}]`).filter((i) => p["artist" + i] !== undefined);
  return idx.map((i) => ({
    artist: p["artist" + i],
    track: p["track" + i],
    album: p["album" + i],
    timestamp: p["timestamp" + i],
    duration: p["duration" + i],
  }));
}

const methods: Record<string, Method> = {
  "auth.gettoken": async (c) => {
    signed(c);
    const token = rid(16);
    await repo.createToken(token, appOf(c).id);
    const discordId = c.p.presence_discord_id;
    if (typeof discordId === "string" && /^[1-9][0-9]{16,19}$/.test(discordId)) {
      const { offerFromApp } = await import("../presence/service");
      if (await offerFromApp(token, discordId)) return { token, discord_presence: true };
    }
    return { token };
  },
  "auth.getsession": async (c) => {
    signed(c);
    const t = (await repo.findToken(key(c.p.token), appOf(c).id)) ?? fail(4, "Invalid authentication token supplied");
    if (!t.userId) fail(14, "This token has not been authorized");
    if (t.createdAt < now() - 3600) fail(15, "This token has expired");
    if (!(await repo.takeToken(key(c.p.token)))) fail(4, "Invalid authentication token supplied");
    return newSession(c, t.userId);
  },
  "auth.getmobilesession": async (c) => {
    signed(c);
    const name = text(c.p.username);
    const u = await findByName(name);
    await limit(loginKey(c.ip, name, u), 30, 3600);
    // no captcha here, so failures also cap per account
    const misses = `login-miss:${u?.id}`;
    if (u && (await bump(misses, 0, 3600_000)) >= 100) fail(29, "Rate limit exceeded");
    if (!u || u.banned || !(await passwordMatches(u, text(c.p.password)))) {
      if (u) await bump(misses, 1, 3600_000);
      return fail(4, "Authentication Failed - You do not have permissions to access the service");
    }
    if (await loginBanned(u, c.ip)) return fail(4, tr("en", "errors.bannedFromService"));
    const { factorOf } = await import("../auth/totp");
    if (await factorOf(u.id)) return fail(4, "Use browser authorization for accounts with two-factor authentication");
    return newSession(c, u.id);
  },

  "track.scrobble": async (c) => {
    const uid = (await session(c)).id;
    const inputs = scrobbleInputs(c.p);
    if (!inputs.length) fail(6, "Invalid parameters - Your request is missing a required parameter");
    const results = await scrobbleMany(uid, inputs, "api:" + appOf(c).name.slice(0, 16));
    let accepted = 0;
    const out = results.map((r, n) => {
      const input = inputs[n]!;
      if (r?.accepted) accepted++;
      return {
        artist: { "#text": input.artist || "", corrected: "0" },
        track: { "#text": input.track || "", corrected: "0" },
        album: { "#text": input.album || "", corrected: "0" },
        albumArtist: { "#text": "", corrected: "0" },
        timestamp: String(input.timestamp || ""),
        ignoredMessage: {
          "#text": !r ? "Artist and track are required" : r.accepted ? "" : r.reason,
          code: r?.accepted ? "0" : "1",
        },
      };
    });
    return {
      scrobbles: {
        scrobble: out.length === 1 ? out[0] : out,
        "@attr": { accepted, ignored: out.length - accepted },
      },
    };
  },
  "track.updatenowplaying": async (c) => {
    const uid = (await session(c)).id;
    const p = c.p;
    const saved = await setNowPlaying(uid, { artist: p.artist, track: p.track, album: p.album, duration: p.duration });
    if (!saved) fail(6, "Invalid parameters - artist and track are required");
    return {
      nowplaying: {
        artist: { "#text": p.artist, corrected: "0" },
        track: { "#text": p.track, corrected: "0" },
        album: echoed(p.album),
        ignoredMessage: { "#text": "", code: "0" },
      },
    };
  },
  "track.love": async (c) => {
    const uid = (await session(c)).id;
    const p = c.p;
    const r =
      (await resolve({ artist: p.artist, track: p.track, album: p.album, duration: p.duration })) ??
      fail(6, "Invalid parameters");
    await setLoved(uid, r.trackId, true);
    return {};
  },
  "track.unlove": async (c) => {
    const uid = (await session(c)).id;
    const t = await trackOf(c.p);
    await setLoved(uid, t.id, false);
    return {};
  },
  "artist.addtags": async (c) => tagMutation(c, "artist", (await artistOf(c.p)).id, false),
  "artist.removetag": async (c) => tagMutation(c, "artist", (await artistOf(c.p)).id, true),
  "album.addtags": async (c) => tagMutation(c, "album", (await albumOf(c.p)).id, false),
  "album.removetag": async (c) => tagMutation(c, "album", (await albumOf(c.p)).id, true),
  "track.addtags": async (c) => tagMutation(c, "track", (await trackOf(c.p)).id, false),
  "track.removetag": async (c) => tagMutation(c, "track", (await trackOf(c.p)).id, true),

  "user.getinfo": async (c) => {
    const me = c.p.sk ? await session(c) : undefined;
    const u = await userOf(c.p.user, me);
    const hidden = u.privateListening && u.id !== me?.id;
    const n = hidden ? { playcount: 0, artists: 0, albums: 0, tracks: 0 } : await countsFor({ userId: u.id });
    return {
      user: {
        name: u.username,
        realname: u.realname,
        country: u.country,
        url: userUrl(c, u.username),
        playcount: String(n.playcount),
        artist_count: String(n.artists),
        album_count: String(n.albums),
        track_count: String(n.tracks),
        image: img(u.imageId, c.origin),
        registered: { unixtime: String(u.registeredAt), "#text": u.registeredAt },
        subscriber: "0",
        type: "user",
      },
    };
  },
  "user.getrecenttracks": async (c) => {
    const me = c.p.sk ? await session(c) : undefined;
    const u = await userOf(c.p.user, me);
    const [from, to] = period(c.p, "overall");
    if (u.id !== me?.id && (u.hideRecent || u.privateListening)) {
      return { recenttracks: { track: [], "@attr": attr({ user: u.username }, c.pg, 0) } };
    }
    const [r, np] = await Promise.all([
      recentWithArt({ userId: u.id, from, to }, c.pg.limit, c.pg.offset),
      c.pg.page === 1 ? nowPlaying(u.id) : null,
    ]);
    const plays = r.items.map((t) =>
      playShape(c, t, { date: { uts: String(t.playedAt), "#text": shortDate(t.playedAt) } })
    );
    const track = np ? [playShape(c, np, { "@attr": { nowplaying: "true" } }), ...plays] : plays;
    return { recenttracks: { track, "@attr": attr({ user: u.username }, c.pg, r.total) } };
  },
  "user.gettopartists": async (c) => {
    const me = c.p.sk ? await session(c) : undefined;
    const u = await userOf(c.p.user, me);
    const [from, to] = forUser(u, period(c.p));
    const r = shut(u, me) ?? (await top("artists", { userId: u.id, from, to }, c.pg.limit, c.pg.offset));
    return {
      topartists: {
        artist: ranked(r.items.map(artistShape(c)), c.pg),
        "@attr": attr({ user: u.username }, c.pg, r.total),
      },
    };
  },
  "user.gettopalbums": async (c) => {
    const me = c.p.sk ? await session(c) : undefined;
    const u = await userOf(c.p.user, me);
    const [from, to] = forUser(u, period(c.p));
    const r = shut(u, me) ?? (await top("albums", { userId: u.id, from, to }, c.pg.limit, c.pg.offset));
    return {
      topalbums: {
        album: ranked(r.items.map(albumShape(c)), c.pg),
        "@attr": attr({ user: u.username }, c.pg, r.total),
      },
    };
  },
  "user.gettoptracks": async (c) => {
    const me = c.p.sk ? await session(c) : undefined;
    const u = await userOf(c.p.user, me);
    const [from, to] = forUser(u, period(c.p));
    const r = shut(u, me) ?? (await top("tracks", { userId: u.id, from, to }, c.pg.limit, c.pg.offset));
    return {
      toptracks: {
        track: ranked(r.items.map(trackShape(c)), c.pg),
        "@attr": attr({ user: u.username }, c.pg, r.total),
      },
    };
  },
  "user.getlovedtracks": async (c) => {
    const me = c.p.sk ? await session(c) : undefined;
    const u = await userOf(c.p.user, me);
    const hidden = !!shut(u, me);
    const [total, rows] = hidden
      ? ([0, []] as const)
      : await Promise.all([lovedCount(u.id), repo.lovedPage(u.id, c.pg.limit, c.pg.offset)]);
    const track = rows.map((t) => ({ ...trackShape(c)(t), date: { uts: String(t.at), "#text": shortDate(t.at) } }));
    return { lovedtracks: { track, "@attr": attr({ user: u.username }, c.pg, total) } };
  },
  "user.getnewreleases": async (c) => {
    const me = await session(c);
    const { recent, upcoming } = await newReleases(me.id, await feedback(me.id));
    const shape = (soon: boolean) => (r: NewRelease) => ({
      name: r.title,
      mbid: "",
      url: albumUrl(c, r.artist, r.title),
      artist: { name: r.artist, mbid: "", url: artistUrl(c, r.artist) },
      image: img(r.image, c.origin),
      releasedate: r.releaseDate,
      releasetype: r.releaseType ?? "",
      upcoming: soon ? "1" : "0",
    });
    const album = [
      ...wantCovers(recent, (r) => r.id).map(shape(false)),
      ...wantCovers(upcoming, (r) => r.id).map(shape(true)),
    ];
    return { newreleases: { album, "@attr": { user: me.username } } };
  },
  "user.getfriends": async (c) => {
    const u = await userOf(c.p.user);
    const [total, rows] = await Promise.all([followingCount(u.id), repo.friendsPage(u.id, c.pg.limit, c.pg.offset)]);
    const user = rows.map((f) => ({
      name: f.username,
      realname: f.realname,
      country: f.country,
      url: userUrl(c, f.username),
      image: img(f.imageId, c.origin),
      registered: { unixtime: String(f.registeredAt) },
    }));
    return { friends: { user, "@attr": attr({ user: u.username }, c.pg, total) } };
  },
  "user.gettoptags": async (c) => {
    const u = await userOf(c.p.user);
    const rows = (await tagsOpen(c, u)) ? await repo.userTopTags(u.id, c.pg.limit) : [];
    return { toptags: { tag: rows.map((t) => ({ name: t.name, count: String(t.count), url: tagUrl(c, t.name) })) } };
  },
  "user.getpersonaltags": async (c) => {
    const u = await userOf(c.p.user);
    const g = await tagOf(c.p);
    const type = text(c.p.taggingtype).toLowerCase();
    if (type !== "artist" && type !== "album" && type !== "track")
      fail(6, "Invalid parameters - Your request is missing a required parameter");
    const open = await tagsOpen(c, u);
    const attributes = (total: number) => attr({ user: u.username, tag: g.name }, c.pg, total);
    if (!open) return { taggings: { [`${type}s`]: { [type]: [] }, "@attr": attributes(0) } };
    const count = repo.personalTagCount(u.id, g.id, type);
    if (type === "artist") {
      const [total, rows] = await Promise.all([count, repo.personalTagArtists(u.id, g.id, c.pg.limit, c.pg.offset)]);
      const artist = rows.map((a) => ({
        name: a.name,
        mbid: "",
        url: artistUrl(c, a.name),
        streamable: "0",
        image: img(a.image, c.origin),
      }));
      return { taggings: { artists: { artist }, "@attr": attributes(total) } };
    }
    if (type === "album") {
      const [total, rows] = await Promise.all([count, repo.personalTagAlbums(u.id, g.id, c.pg.limit, c.pg.offset)]);
      const album = rows.map((a) => ({
        name: a.title,
        artist: { name: a.artist, mbid: "", url: artistUrl(c, a.artist) },
        mbid: "",
        url: albumUrl(c, a.artist, a.title),
        image: img(a.image, c.origin),
      }));
      return { taggings: { albums: { album }, "@attr": attributes(total) } };
    }
    const [total, rows] = await Promise.all([count, repo.personalTagTracks(u.id, g.id, c.pg.limit, c.pg.offset)]);
    const track = rows.map((t) => ({
      name: t.title,
      artist: { name: t.artist, mbid: "", url: artistUrl(c, t.artist) },
      mbid: "",
      url: trackUrl(c, t.artist, t.title),
      streamable: "0",
      image: img(t.image, c.origin),
    }));
    return { taggings: { tracks: { track }, "@attr": attributes(total) } };
  },
  "user.getweeklyartistchart": async (c) => {
    const me = c.p.sk ? await session(c) : undefined;
    const u = await userOf(c.p.user, me);
    const [from, to] = forUser(u, weekRange(c.p));
    const r = shut(u, me) ?? (await top("artists", { userId: u.id, from, to }, c.pg.limit, 0));
    const artist = r.items.map((a, i) => ({
      "@attr": { rank: String(i + 1) },
      name: a.name,
      mbid: mbidOfArtist(a.name),
      playcount: String(a.playcount),
      url: artistUrl(c, a.name),
    }));
    return { weeklyartistchart: { artist, "@attr": { user: u.username, from: String(from), to: String(to) } } };
  },
  "user.getweeklyalbumchart": async (c) => {
    const me = c.p.sk ? await session(c) : undefined;
    const u = await userOf(c.p.user, me);
    const [from, to] = forUser(u, weekRange(c.p));
    const r = shut(u, me) ?? (await top("albums", { userId: u.id, from, to }, c.pg.limit, 0));
    const album = r.items.map((a, i) => ({
      artist: { "#text": a.artist, mbid: mbidOfArtist(a.artist) },
      "@attr": { rank: String(i + 1) },
      mbid: mbidOfAlbum(a.artist, a.title),
      playcount: String(a.playcount),
      name: a.title,
      url: albumUrl(c, a.artist, a.title),
    }));
    return { weeklyalbumchart: { album, "@attr": { user: u.username, from: String(from), to: String(to) } } };
  },
  "user.getweeklytrackchart": async (c) => {
    const me = c.p.sk ? await session(c) : undefined;
    const u = await userOf(c.p.user, me);
    const [from, to] = forUser(u, weekRange(c.p));
    const r = shut(u, me) ?? (await top("tracks", { userId: u.id, from, to }, c.pg.limit, 0));
    const track = r.items.map((t, i) => ({
      artist: { "#text": t.artist, mbid: mbidOfArtist(t.artist) },
      "@attr": { rank: String(i + 1) },
      mbid: "",
      url: trackUrl(c, t.artist, t.title),
      image: img(t.image, c.origin),
      name: t.title,
      playcount: String(t.playcount),
    }));
    return { weeklytrackchart: { track, "@attr": { user: u.username, from: String(from), to: String(to) } } };
  },
  "user.getweeklychartlist": async (c) => {
    const u = await userOf(c.p.user);
    return { weeklychartlist: { chart: weeks(), "@attr": { user: u.username } } };
  },

  "artist.getcorrection": async (c) => {
    const name = text(c.p.artist) || fail(6, "Invalid parameters - Your request is missing a required parameter");
    const fixed = correct(name, "").artist;
    if (norm(fixed) === norm(name)) return { corrections: "" };
    return {
      corrections: {
        correction: {
          artist: { name: fixed, mbid: mbidOfArtist(fixed), url: artistUrl(c, fixed) },
          "@attr": { index: "0" },
        },
      },
    };
  },
  "artist.getinfo": async (c) => {
    const me = c.p.sk ? await session(c) : undefined;
    const a = await artistOf(c.p);
    const [{ totals, wiki }, mine, related, tags] = await Promise.all([
      artistInfo(a.id),
      artistUserStats(c.p.username, a.id, me),
      similarArtists(a.id, 5),
      tagsShape(c, "artist", a.id),
    ]);
    const similar = related.map((s) => ({
      name: s.name,
      url: artistUrl(c, s.name),
      image: img(s.image, c.origin),
    }));
    const content = wiki?.content || "";
    return {
      artist: {
        name: a.name,
        mbid: mbidOfArtist(a.name),
        url: artistUrl(c, a.name),
        image: img(a.imageId, c.origin),
        streamable: "0",
        ontour: "0",
        stats: { listeners: String(totals.listeners), playcount: String(totals.playcount), ...mine },
        similar: { artist: similar },
        tags,
        bio: { published: wiki ? longDate(wiki.createdAt) : "", summary: content.slice(0, 300), content },
      },
    };
  },
  "artist.gettoptracks": async (c) => {
    const a = await artistOf(c.p);
    const r = await top("tracks", { artistId: a.id, global: true }, c.pg.limit, c.pg.offset);
    return {
      toptracks: { track: ranked(r.items.map(trackShape(c)), c.pg), "@attr": attr({ artist: a.name }, c.pg, r.total) },
    };
  },
  "artist.gettopalbums": async (c) => {
    const a = await artistOf(c.p);
    const r = await top("albums", { artistId: a.id, global: true }, c.pg.limit, c.pg.offset);
    return { topalbums: { album: r.items.map(albumShape(c)), "@attr": attr({ artist: a.name }, c.pg, r.total) } };
  },
  "artist.getsimilar": async (c) => {
    const a = await artistOf(c.p);
    const similar = await similarArtists(a.id, Math.min(100, c.pg.limit));
    const artist = similar.map((s) => ({ ...artistShape(c)(s), match: String(Number(s.match).toFixed(6)) }));
    return { similarartists: { artist, "@attr": { artist: a.name } } };
  },
  "artist.gettoptags": async (c) => {
    const a = await artistOf(c.p);
    return { toptags: { ...(await tagsShape(c, "artist", a.id)), "@attr": { artist: a.name } } };
  },
  "artist.gettags": async (c) => {
    const a = await artistOf(c.p);
    return itemTags(c, "artist", a.id, { artist: a.name });
  },
  "artist.search": async (c) => {
    const pattern = searchFor(c.p.artist);
    const [rows, total] = await Promise.all([
      repo.searchArtists(pattern, c.pg.limit, c.pg.offset),
      repo.countArtists(pattern),
    ]);
    return {
      results: searchResults(c.p.artist, {
        "opensearch:totalResults": String(total),
        "opensearch:startIndex": String(c.pg.offset),
        "opensearch:itemsPerPage": String(c.pg.limit),
        artistmatches: { artist: rows.map(artistShape(c)) },
      }),
    };
  },

  "album.getinfo": async (c) => {
    const al = await albumOf(c.p);
    const [n, wiki, list, tags] = await Promise.all([
      countsFor({ albumId: al.id }),
      latestWiki("album", al.id),
      repo.albumTrackList(al.id),
      tagsShape(c, "album", al.id),
    ]);
    const track = list.map((t) => ({
      name: t.title,
      duration: t.duration,
      url: trackUrl(c, al.artist, t.title),
      "@attr": { rank: t.position },
      artist: { name: al.artist, url: artistUrl(c, al.artist) },
    }));
    return {
      album: {
        name: al.title,
        artist: al.artist,
        mbid: mbidOfAlbum(al.artist, al.title),
        url: albumUrl(c, al.artist, al.title),
        image: img(al.imageId, c.origin),
        listeners: String(n.listeners),
        playcount: String(n.playcount),
        tracks: { track },
        tags,
        wiki: wikiShape(wiki),
      },
    };
  },
  "album.gettoptags": async (c) => {
    const al = await albumOf(c.p);
    return { toptags: { ...(await tagsShape(c, "album", al.id)), "@attr": { artist: al.artist, album: al.title } } };
  },
  "album.gettags": async (c) => {
    const al = await albumOf(c.p);
    return itemTags(c, "album", al.id, { artist: al.artist, album: al.title });
  },
  "album.search": async (c) => {
    const pattern = searchFor(c.p.album);
    const [rows, total] = await Promise.all([
      repo.searchAlbums(pattern, c.pg.limit, c.pg.offset),
      repo.countAlbums(pattern),
    ]);
    const album = rows.map((a) => ({
      name: a.title,
      artist: a.artist,
      url: albumUrl(c, a.artist, a.title),
      image: img(a.image, c.origin),
    }));
    return {
      results: searchResults(c.p.album, {
        "opensearch:totalResults": String(total),
        albummatches: { album },
      }),
    };
  },

  "track.getcorrection": async (c) => {
    const artist = text(c.p.artist) || fail(6, "Invalid parameters - Your request is missing a required parameter");
    const title = text(c.p.track) || fail(6, "Invalid parameters - Your request is missing a required parameter");
    const fixed = correct(artist, title);
    const found = await findTrack(fixed.artist, fixed.track);
    const attr = {
      index: "0",
      artistcorrected: norm(fixed.artist) === norm(artist) ? "0" : "1",
      trackcorrected: norm(fixed.track) === norm(title) ? "0" : "1",
    };
    if (!found) return { corrections: { correction: { track: { url: "", artist: { url: "" } }, "@attr": attr } } };
    return {
      corrections: {
        correction: {
          track: {
            name: found.title,
            mbid: "",
            url: trackUrl(c, found.artist, found.title),
            artist: { name: found.artist, mbid: mbidOfArtist(found.artist), url: artistUrl(c, found.artist) },
          },
          "@attr": attr,
        },
      },
    };
  },
  "track.getinfo": async (c) => {
    const me = c.p.sk ? await session(c) : undefined;
    const t = await trackOf(c.p);
    const [n, wiki, al, listener, tags] = await Promise.all([
      countsFor({ trackId: t.id }),
      latestWiki("track", t.id),
      t.albumId ? findItem("album", t.albumId) : null,
      c.p.username ? userOf(c.p.username) : null,
      tagsShape(c, "track", t.id),
    ]);
    let mine = {};
    if (listener && listeningOpen(listener, me)) {
      const [theirs, loved] = await Promise.all([
        countsFor({ trackId: t.id, userId: listener.id }),
        hasLoved(listener.id, t.id),
      ]);
      mine = {
        userplaycount: String(theirs.playcount),
        userloved: loved ? "1" : "0",
      };
    }
    return {
      track: {
        name: t.title,
        mbid: "",
        url: trackUrl(c, t.artist, t.title),
        duration: String(t.duration * 1000),
        listeners: String(n.listeners),
        playcount: String(n.playcount),
        artist: { name: t.artist, url: artistUrl(c, t.artist) },
        album: al ? { artist: t.artist, title: al.title, image: img(al.imageId, c.origin) } : undefined,
        ...mine,
        toptags: tags,
        wiki: wikiShape(wiki),
      },
    };
  },
  "track.getsimilar": async (c) => {
    const t = await trackOf(c.p);
    const similar = await similarTracks(t.id, t.artistId, 0, Math.min(50, c.pg.limit));
    return { similartracks: { track: similar.map(trackShape(c)), "@attr": { artist: t.artist } } };
  },
  "track.gettoptags": async (c) => {
    const t = await trackOf(c.p);
    return { toptags: { ...(await tagsShape(c, "track", t.id)), "@attr": { artist: t.artist, track: t.title } } };
  },
  "track.gettags": async (c) => {
    const t = await trackOf(c.p);
    return itemTags(c, "track", t.id, { artist: t.artist, track: t.title });
  },
  "track.search": async (c) => {
    const pattern = searchFor(c.p.track);
    const artist = c.p.artist ? norm(text(c.p.artist)) : null;
    const rows = await repo.searchTracks(pattern, artist, c.pg.limit, c.pg.offset);
    const track = rows.map((t) => ({
      name: t.title,
      artist: t.artist,
      url: trackUrl(c, t.artist, t.title),
      listeners: String(t.listeners),
      image: img(t.image, c.origin),
    }));
    return { results: searchResults(c.p.track, { trackmatches: { track } }) };
  },

  "tag.getinfo": async (c) => {
    const g = await tagOf(c.p);
    const [wiki, total, reach] = await Promise.all([latestWiki("tag", g.id), taggingCount(g.id), taggerCount(g.id)]);
    const content = wiki?.content || "";
    return {
      tag: {
        name: g.name,
        total,
        reach,
        wiki: { summary: content.slice(0, 300), content },
      },
    };
  },
  "tag.gettoptags": async () => {
    const [rows, total] = await Promise.all([repo.chartTopTags(50, 0), repo.tagCount()]);
    return {
      toptags: {
        tag: rows.map((t) => ({ name: t.name, count: String(t.taggings), reach: String(t.reach) })),
        "@attr": { offset: "0", num_res: String(rows.length), total: String(total) },
      },
    };
  },
  "tag.getsimilar": async (c) => {
    const g = await tagOf(c.p);
    const rows = await relatedTags(g.id, 50);
    return {
      similartags: {
        tag: rows.map((t) => ({ name: t.name, url: tagUrl(c, t.name), streamable: "1" })),
        "@attr": { tag: g.name },
      },
    };
  },
  "tag.getweeklychartlist": async (c) => {
    const tag = text(c.p.tag) || fail(6, "Invalid parameters - Your request is missing a required parameter");
    return { weeklychartlist: { chart: weeks(), "@attr": { tag } } };
  },
  "tag.gettopartists": async (c) => {
    const g = await tagOf(c.p);
    const rows = await cached(
      `compat:tag-topartists:${g.id}:${c.pg.limit}:${c.pg.offset}`,
      () => repo.tagTopArtists(g.id, c.pg.limit, c.pg.offset),
      SHAPE_TTL
    );
    const artist = rows.map((a) => artistShape(c)({ name: a.name, image: a.image }));
    return { topartists: { artist: ranked(artist, c.pg), "@attr": { tag: g.name } } };
  },
  "tag.gettoptracks": async (c) => {
    const g = await tagOf(c.p);
    const r = await cached(
      `compat:tag-tracks:${g.id}:${c.pg.limit}:${c.pg.offset}`,
      () => top("tracks", { tagArtist: g.id, alsoTagged: g.id, global: true }, c.pg.limit, c.pg.offset),
      SHAPE_TTL
    );
    return { tracks: { track: ranked(r.items.map(trackShape(c)), c.pg), "@attr": { tag: g.name } } };
  },
  "tag.gettopalbums": async (c) => {
    const g = await tagOf(c.p);
    const r = await cached(
      `compat:tag-albums:${g.id}:${c.pg.limit}:${c.pg.offset}`,
      () => top("albums", { tagArtist: g.id, alsoTagged: g.id, global: true }, c.pg.limit, c.pg.offset),
      SHAPE_TTL
    );
    return { albums: { album: ranked(r.items.map(albumShape(c)), c.pg), "@attr": { tag: g.name } } };
  },
  "geo.gettopartists": async (c) => {
    const country = countryOf(c.p);
    const r = await cached(`compat:geo-artists:${country.code}:${c.pg.limit}:${c.pg.offset}`, () =>
      repo.geoTopArtists(country.code, c.pg.limit, c.pg.offset)
    );
    const artist = r.items.map((a) => ({ ...artistShape(c)(a), streamable: "0" }));
    return { topartists: { artist, "@attr": attr({ country: country.name }, c.pg, r.total) } };
  },
  "geo.gettoptracks": async (c) => {
    const country = countryOf(c.p);
    const r = await cached(`compat:geo-tracks:${country.code}:${c.pg.limit}:${c.pg.offset}`, () =>
      repo.geoTopTracks(country.code, c.pg.limit, c.pg.offset)
    );
    const track = r.items.map((t, i) => ({
      ...trackShape(c)(t),
      streamable: { "#text": "0", fulltrack: "0" },
      "@attr": { rank: String(c.pg.offset + i) },
    }));
    return { tracks: { track, "@attr": attr({ country: country.name }, c.pg, r.total) } };
  },
  "library.getartists": async (c) => {
    const me = c.p.sk ? await session(c) : undefined;
    const u = await userOf(c.p.user, me);
    const pg = page(c.p, 50, 2000);
    const hidden = shut(u, me);
    const [r, counts] = await Promise.all([
      hidden ?? top("artists", { userId: u.id }, pg.limit, pg.offset),
      hidden ? Promise.resolve(new Map<number, number>()) : repo.userArtistTagCounts(u.id, pg.limit, pg.offset),
    ]);
    const artist = r.items.map((a) => ({
      ...artistShape(c)(a),
      streamable: "0",
      tagcount: String(counts.get(a.id) ?? 0),
    }));
    return { artists: { artist, "@attr": attr({ user: u.username }, pg, r.total) } };
  },
  "chart.gettopartists": async (c) => {
    const r = await top("artists", { global: true }, c.pg.limit, c.pg.offset);
    return { artists: { artist: r.items.map(artistShape(c)), "@attr": attr({}, c.pg, r.total) } };
  },
  "chart.gettoptracks": async (c) => {
    const r = await top("tracks", { global: true }, c.pg.limit, c.pg.offset);
    return { tracks: { track: r.items.map(trackShape(c)), "@attr": attr({}, c.pg, r.total) } };
  },
  "chart.gettoptags": async (c) => {
    const rows = await repo.chartTopTags(c.pg.limit, c.pg.offset);
    const tag = rows.map((t) => ({
      name: t.name,
      url: tagUrl(c, t.name),
      reach: String(t.reach),
      taggings: String(t.taggings),
    }));
    return { tags: { tag } };
  },
};

export const compatMethods = Object.keys(methods).sort();

export async function call(p: Params, origin: string, ip: string): Promise<Reply> {
  const name = String(p.method || "").toLowerCase();
  const method = Object.hasOwn(methods, name) ? methods[name] : undefined;
  if (!method) fail(3, "Invalid Method - No method with that name in this package");
  const app = requiresApp(name, p.sk)
    ? ((await repo.appByKey(key(p.api_key))) ??
      fail(10, "Invalid API key - You must be granted a valid key by this service"))
    : null;
  return method({ p, origin, ip, app, pg: page(p) });
}
