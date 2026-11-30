import { Router, fail, oneOf } from "../http";
import { journalsOf } from "../journals/repo";
import { recentForFeed, top } from "../listening/repo";
import { coarse, range, FOREVER } from "../listening/period";
import { featureCatalog } from "../../shared/i18n/features";
import { SITE_URL } from "../mail";
import { canSee, canSeeCharts, requireVisibleUser } from "../users/service";
import { norm } from "../util";
import { albumUrl, artistUrl, scrobbleAnchor, trackUrl, userUrl } from "../../shared/paths";
import { rss, type Feed, type FeedItem } from "./xml";

export const router = new Router();
const absolute = (path: string) => new URL(path, SITE_URL).href;
const FEED_TTL_MS = 2 * 60_000;
const VISIBILITY_TTL_MS = 60_000;
const MAX_CACHED_FEEDS = 512;
const EXCERPT_LENGTH = 320;
type FeedAccess = { recent: boolean; charts: boolean };
type CachedFeed = { feed: Feed; expiresAt: number; revalidatedAt: number; access: FeedAccess };
const feedCache = new Map<string, CachedFeed>();

type Kind = "journal" | "recent" | "artists" | "albums" | "tracks";

const canRead = (access: FeedAccess, kind: Kind) =>
  (kind !== "recent" || access.recent) && (kind === "journal" || kind === "recent" || access.charts);

const excerpt = (body: string) =>
  body.length > EXCERPT_LENGTH ? body.slice(0, EXCERPT_LENGTH).replace(/\s+\S*$/, "") + "…" : body;

function feedResponse(req: Request, feed: Feed, self: string) {
  const body = rss(feed, self);
  const etag = `"${new Bun.CryptoHasher("sha256").update(body).digest("hex")}"`;
  const unchanged = req.headers.get("if-none-match") === etag;
  return new Response(unchanged ? null : body, {
    status: unchanged ? 304 : 200,
    headers: { "Content-Type": "application/rss+xml; charset=utf-8", "Cache-Control": "no-cache", ETag: etag },
  });
}

router.get("/api/feeds/:name/:kind", async (c) => {
  const name = c.params[0]!;
  const kind = oneOf(c.params[1], ["journal", "recent", "artists", "albums", "tracks"]);
  if (!kind) return fail(404, "notFound");

  const isChart = kind !== "journal" && kind !== "recent";
  const period = oneOf(c.q.get("period"), ["7day", "1month", "3month", "6month", "12month", "overall"]) ?? "7day";
  const key = kind === "journal" ? null : JSON.stringify([norm(name), kind, period]);
  const self = absolute(c.url.pathname + c.url.search);
  const now = Date.now();
  if (key !== null) {
    const cached = feedCache.get(key);
    if (cached && cached.expiresAt > now) {
      if (cached.revalidatedAt > now) {
        if (!canRead(cached.access, kind)) fail(403, "userKeepsTheirListeningPrivate");
        return feedResponse(c.req, cached.feed, self);
      }
      const u = await requireVisibleUser(name, null);
      const access = { recent: canSee(u, null), charts: canSeeCharts(u, null) };
      if (!canRead(access, kind)) fail(403, "userKeepsTheirListeningPrivate");
      cached.access = access;
      cached.revalidatedAt = now + VISIBILITY_TTL_MS;
      return feedResponse(c.req, cached.feed, self);
    }
    feedCache.delete(key);
  }

  const u = await requireVisibleUser(name, null);
  if (kind === "recent" && !canSee(u, null)) fail(403, "userKeepsTheirListeningPrivate");
  if (isChart && !canSeeCharts(u, null)) fail(403, "userKeepsTheirListeningPrivate");

  const [from, to] = isChart ? coarse(range(new URLSearchParams({ period }))) : [0, FOREVER];
  const base = userUrl(u.username);
  const items: FeedItem[] = [];
  let link = base;
  if (kind === "journal") {
    link += "/journal";
    for (const post of await journalsOf(u.id, 30, 0)) {
      const url = absolute(`${base}/journal/${post.id}`);
      items.push({ id: url, title: post.title, link: url, description: excerpt(post.body), published: post.createdAt });
    }
  } else if (kind === "recent") {
    link += "/library";
    const plays = await recentForFeed({ userId: u.id, from: 0, to: FOREVER }, 50);
    for (const play of plays) {
      const url = absolute(`${link}#${scrobbleAnchor(play.id)}`);
      items.push({
        id: `sonosphere:scrobble:${play.id}`,
        title: `${play.artist} - ${play.title}`,
        link: url,
        description: play.album || `${play.artist} - ${play.title}`,
        published: play.playedAt,
      });
    }
  } else {
    link += `/library/${kind}?period=${period}`;
    const chart = await top(kind, { userId: u.id, from, to }, 50);
    chart.items.forEach((item, i) => {
      const title = "name" in item ? item.name : `${item.artist} - ${item.title}`;
      const path =
        "name" in item
          ? artistUrl(item.name)
          : kind === "albums"
            ? albumUrl(item.artist, item.title)
            : trackUrl(item.artist, item.title);
      items.push({
        id: absolute(path),
        title: `${i + 1}. ${title}`,
        link: absolute(path),
        description: String(item.playcount),
      });
    });
  }
  const title = `Sonosphere / ${u.username} / ${featureCatalog("en")[kind]}`;
  const feed: Feed = {
    title,
    link: absolute(link),
    description: title,
    items,
  };
  const cached = {
    feed,
    expiresAt: now + FEED_TTL_MS,
    revalidatedAt: now + VISIBILITY_TTL_MS,
    access: { recent: canSee(u, null), charts: canSeeCharts(u, null) },
  };
  if (key !== null && (feedCache.get(key)?.expiresAt ?? 0) < cached.expiresAt) {
    if (feedCache.size >= MAX_CACHED_FEEDS && !feedCache.has(key)) feedCache.delete(feedCache.keys().next().value!);
    feedCache.set(key, cached);
  }
  return feedResponse(c.req, feed, self);
});
