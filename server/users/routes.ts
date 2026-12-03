import { requireAlbum, requireArtist, requireTag } from "../catalog/service";
import { midnight, zoneFrom } from "../time";
import { confirmed, need } from "../guards";
import { bad, fail, int, missing, oneOf, paging, Router } from "../http";
import { coarse, FOREVER, range } from "../listening/period";
import * as listening from "../listening/repo";
import { blasts, milestones, report, stats } from "../listening/service";
import { compareReports } from "../listening/comparison";
import { orbitExtras } from "../listening/orbit";
import { notifiedSince, notify } from "../notifications/repo";
import { neighbours } from "../recommend/service";
import { followingListeningChanged } from "../realtime";
import { artistLibrary, profileCore, profileDetails } from "./profile";
import * as repo from "./repo";
import { canSee, canSeeCharts, hiddenFrom, requireUser, requireVisibleUser } from "./service";
import {
  type Blasts,
  type ListeningStats,
  type Milestones,
  type Report,
  type ReportComparison,
  reportType,
} from "../../shared/listening";
import type {
  FollowResult,
  Neighbours,
  People,
  Profile,
  ProfileCore,
  ProfileDetails,
  UserArtistLibrary,
  UserLoved,
  UserRecent,
  UserTags,
  UserTop,
} from "../../shared/users";
import type { OrbitExtras } from "../../shared/orbit";
import { limit } from "../trust/service";
import { clean, now } from "../util";
import { wantCovers } from "../metadata/wanted";

export const router = new Router();

const PRIVATE = "userKeepsTheirListeningPrivate";
// unfollowing and following again within this window doesn't notify twice
const REFOLLOW_QUIET = 30 * 86400;
const KINDS = ["artists", "albums", "tracks"] as const;
const MAX_LIBRARY_OFFSET = 10_000;
const positiveId = (n: number | null): n is number => n !== null && n > 0 && n <= 2147483647;

async function libraryFilters(q: URLSearchParams): Promise<listening.Scope> {
  const artistId = int(q.get("artistId"));
  const albumId = int(q.get("albumId"));
  const trackId = int(q.get("trackId"));
  const artist = clean(q.get("artist"));
  const album = clean(q.get("album"));
  const albumArtist = clean(q.get("albumArtist"));
  const [artistRow, albumRow] = await Promise.all([
    artist ? requireArtist(artist) : null,
    album && albumArtist ? requireAlbum(albumArtist, album) : null,
  ]);
  return {
    artistId: positiveId(artistId) ? artistId : artistRow?.id,
    albumId: positiveId(albumId) ? albumId : albumRow?.id,
    trackId: positiveId(trackId) ? trackId : undefined,
    albumTitle: albumRow || positiveId(albumId) ? undefined : album || undefined,
    source: clean(q.get("source")) || undefined,
  };
}

router.get<Profile | ProfileCore>("/api/user", async (c) => {
  const u = await requireVisibleUser(c.q.get("name"), c.user);
  if (c.q.get("core") === "1") return profileCore(u, c.user);
  const [core, details] = await Promise.all([profileCore(u, c.user), profileDetails(u, c.user, zoneFrom(c.q), true)]);
  return { ...core, ...details };
});

router.get<ProfileDetails>("/api/user/details", async (c) => {
  const u = await requireVisibleUser(c.q.get("name"), c.user);
  return profileDetails(u, c.user, zoneFrom(c.q), c.q.get("overview") === "1");
});

router.get<UserRecent>("/api/user/recent", async (c) => {
  const u = await requireVisibleUser(c.q.get("name"), c.user);
  const pg = paging(c.q);
  if (!canSee(u, c.user)) return { items: [], total: 0, hidden: true, ...pg };
  const shareable = !u.banned && canSee(u, null);
  if (c.q.has("scrobble")) {
    const id = int(c.q.get("scrobble"));
    if (!positiveId(id)) return { items: [], total: 0, nowPlaying: null, ...pg };
    const plays = await listening.recentPlay(u.id, id, c.user?.id);
    return { ...plays, nowPlaying: null, shareable, ...pg };
  }
  const [from, to] = range(c.q);
  const filters = await libraryFilters(c.q);
  const scope: listening.Scope = { userId: u.id, from, to, viewerId: c.user?.id, ...filters };
  const cursor = c.q.get("before");
  if (cursor !== null) {
    const match = /^(-?\d{1,10}),(\d{1,10})$/.exec(cursor);
    const playedAt = int(match?.[1]);
    const id = int(match?.[2]);
    if (playedAt === null || playedAt < -2147483648 || playedAt > 2147483647 || !positiveId(id)) {
      return bad("invalidCursor");
    }
    const plays = await listening.recentPage(scope, pg.limit, 0, { playedAt, id });
    return { ...plays, nowPlaying: null, shareable, limit: pg.limit, page: 1, offset: 0 };
  }
  if (pg.offset > MAX_LIBRARY_OFFSET) return { items: [], nowPlaying: null, ...pg };
  const showNowPlaying = pg.page === 1 && !from && to === FOREVER && !Object.values(filters).some(Boolean);
  const [plays, nowPlaying] = await Promise.all([
    listening.recentPage(scope, pg.limit, pg.offset),
    showNowPlaying ? listening.nowPlaying(u.id, c.user?.id) : null,
  ]);
  return { ...plays, nowPlaying, shareable, ...pg };
});

router.get<UserTop>("/api/user/top", async (c) => {
  const u = await requireVisibleUser(c.q.get("name"), c.user);
  const pg = paging(c.q);
  const kind = oneOf(c.q.get("kind"), KINDS) ?? bad("kindArtistsAlbumsTracks");
  if (!canSeeCharts(u, c.user)) return { items: [], total: 0, hidden: true, ...pg };
  if (pg.offset > MAX_LIBRARY_OFFSET) return { items: [], more: false, ...pg };
  const [from, to] = canSee(u, c.user) ? range(c.q) : coarse(range(c.q));
  const scope: listening.Scope = { userId: u.id, from, to, viewerId: c.user?.id, ...(await libraryFilters(c.q)) };
  const [chart, counts] = await Promise.all([
    listening.topPage(kind, scope, pg.limit, pg.offset, pg.page === 1),
    pg.page === 1 ? listening.counts(scope) : undefined,
  ]);
  return { ...chart, ...pg, counts, more: chart.more && pg.offset + pg.limit <= MAX_LIBRARY_OFFSET };
});

router.get<UserArtistLibrary>("/api/user/library/artist", async (c) => {
  const u = await requireVisibleUser(c.q.get("name"), c.user);
  if (!canSeeCharts(u, c.user)) fail(403, PRIVATE);
  return artistLibrary(u, await requireArtist(c.q.get("artist")), c.user?.id);
});

router.get<UserLoved>("/api/user/loved", async (c) => {
  const u = await requireVisibleUser(c.q.get("name"), c.user);
  const pg = paging(c.q);
  if (!canSeeCharts(u, c.user)) return { items: [], total: 0, hidden: true, ...pg };
  const [rows, total] = await Promise.all([
    repo.lovedTracksOf(u.id, c.user?.id, pg.limit, pg.offset),
    repo.lovedCount(u.id),
  ]);
  return { items: wantCovers(rows, (r) => r.id), total, ...pg };
});

router.get<People>("/api/user/following", async (c) => {
  const u = await requireVisibleUser(c.q.get("name"), c.user);
  const pg = paging(c.q);
  const [items, total] = await Promise.all([
    repo.followingPage(u.id, pg.limit, pg.offset, c.user?.id),
    repo.followingCount(u.id),
  ]);
  return { items, total, ...pg };
});

router.get<People>("/api/user/followers", async (c) => {
  const u = await requireVisibleUser(c.q.get("name"), c.user);
  const pg = paging(c.q);
  const [items, total] = await Promise.all([
    repo.followerPage(u.id, pg.limit, pg.offset, c.user?.id),
    repo.followerCount(u.id),
  ]);
  return { items, total, ...pg };
});

router.get<Neighbours>("/api/user/neighbours", async (c) => {
  const u = await requireVisibleUser(c.q.get("name"), c.user);
  return canSeeCharts(u, c.user) ? { items: await neighbours(u.id, 24) } : { items: [], hidden: true };
});

router.get<Report>("/api/user/report", async (c) => {
  const u = await requireVisibleUser(c.q.get("name"), c.user);
  if (!canSee(u, c.user)) return fail(403, PRIVATE);
  const type = reportType(c.q.get("type"));
  const offset = Math.max(0, Math.min(520, Number(c.q.get("offset")) || 0));
  return report(u.id, type, offset, zoneFrom(c.q), c.user?.id);
});

router.get<ListeningStats>("/api/user/stats", async (c) => {
  const u = await requireVisibleUser(c.q.get("name"), c.user);
  if (!canSee(u, c.user)) return fail(403, PRIVATE);
  const offset = Math.max(0, Math.min(100, Number(c.q.get("offset")) || 0));
  return stats(u.id, offset, zoneFrom(c.q), c.user?.id);
});

router.get<OrbitExtras>("/api/user/orbit-extras", async (c) => {
  const u = await requireVisibleUser(c.q.get("name"), c.user);
  if (!canSee(u, c.user)) return fail(403, PRIVATE);
  const year = Number(c.q.get("year"));
  if (!Number.isInteger(year) || year < 2000 || year > new Date().getUTCFullYear()) bad("invalidNumber");
  const z = zoneFrom(c.q);
  const scope = { userId: u.id, from: midnight(z, year, 0, 1), to: midnight(z, year + 1, 0, 1) };
  const [top] = await listening.topArtistsWithoutTotal(scope, 1);
  return orbitExtras(u.id, scope.from, scope.to, top?.id ?? null, canSeeCharts(u, c.user));
});

router.get<ReportComparison>("/api/user/report-comparison", async (c) => {
  const u = await requireVisibleUser(c.q.get("name"), c.user);
  if (!canSee(u, c.user)) return fail(403, PRIVATE);
  return compareReports(u.id, c.q, zoneFrom(c.q));
});

router.get<Blasts>("/api/user/blasts", async (c) => {
  const u = await requireVisibleUser(c.q.get("name"), c.user);
  if (!canSee(u, c.user)) return fail(403, PRIVATE);
  const offset = Math.max(0, Math.min(52, Number(c.q.get("offset")) || 0));
  return blasts(u.id, offset, zoneFrom(c.q), c.user?.id);
});

router.get<Milestones>("/api/user/milestones", async (c) => {
  const u = await requireVisibleUser(c.q.get("name"), c.user);
  if (!canSee(u, c.user)) return fail(403, PRIVATE);
  return milestones(u.id, c.user?.id);
});

router.get<UserTags>("/api/user/tags", async (c) => {
  const u = await requireVisibleUser(c.q.get("name"), c.user);
  const tag = c.q.get("tag");
  if (tag) {
    const t = await requireTag(tag);
    const pg = paging(c.q);
    return { ...(await repo.taggedBy(u.id, t.id, pg.limit, pg.offset)), ...pg, tagged: true };
  }
  const pg = paging(c.q);
  const { items, total } = await repo.tagsUsedBy(u.id, pg.limit, pg.offset);
  return { items, total, limit: pg.limit };
});

router.post<FollowResult>("/api/follow", async (c) => {
  const u = need(c);
  await limit(u, `follow:${u.id}`, 100, 3600, "lotFollowsTryAgainWhile");
  const t = await requireUser(typeof c.body.username === "string" ? c.body.username : null);
  const follow = c.body.follow !== false;
  if (follow && hiddenFrom(t, c.user)) missing("userNotFound");
  if (t.id === u.id) bad("cantFollowYourself");
  if (follow) confirmed(u);
  if (follow && (await repo.blockedEither(u.id, t.id))) fail(403, "cantFollowUser");
  if (!follow) {
    await repo.unfollow(u.id, t.id);
    followingListeningChanged(u.id);
  } else if (await repo.follow(u.id, t.id)) {
    followingListeningChanged(u.id);
    if (!(await notifiedSince(t.id, "follow", u.id, now() - REFOLLOW_QUIET)))
      await notify(t.id, "follow", u.id, {}, true);
  }
  return { isFollowing: follow };
});
