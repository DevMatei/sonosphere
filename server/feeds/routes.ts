import { Router, fail, oneOf } from "../http";
import { journalsOf } from "../journals/repo";
import { recentForFeed, top } from "../listening/repo";
import { coarse, range, FOREVER } from "../listening/period";
import { featureCatalog } from "../../shared/i18n/features";
import { SITE_URL } from "../mail";
import { canSee, canSeeCharts, requireVisibleUser } from "../users/service";
import { albumUrl, artistUrl, scrobbleAnchor, trackUrl, userUrl } from "../../shared/paths";
import { rss, type FeedItem } from "./xml";

export const router = new Router();
const absolute = (path: string) => new URL(path, SITE_URL).href;
const FEED_TTL_MS = 2 * 60_000;
const MAX_CACHED_FEEDS = 512;
const feedCache = new Map<string, { body: string; etag: string; expiresAt: number }>();

function feedResponse(req: Request, { body, etag }: { body: string; etag: string }) {
  const unchanged = req.headers.get("if-none-match") === etag;
  return new Response(unchanged ? null : body, {
    status: unchanged ? 304 : 200,
    headers: { "Content-Type": "application/rss+xml; charset=utf-8", "Cache-Control": "no-cache", ETag: etag },
  });
}

router.get("/api/feeds/:name/:kind", async (c) => {
  const u = await requireVisibleUser(c.params[0]!, null);
  const kind = oneOf(c.params[1], ["journal", "recent", "artists", "albums", "tracks"]);
  if (!kind) return fail(404, "notFound");

  // Recheck visibility even when a conditional request can be served from memory.
  if (kind === "recent" && !canSee(u, null)) fail(403, "userKeepsTheirListeningPrivate");
  const isChart = kind !== "journal" && kind !== "recent";
  if (isChart && !canSeeCharts(u, null)) fail(403, "userKeepsTheirListeningPrivate");

  const period = oneOf(c.q.get("period"), ["7day", "1month", "3month", "6month", "12month", "overall"]) ?? "7day";
  const [from, to] = isChart ? coarse(range(new URLSearchParams({ period }))) : [0, FOREVER];
  const self = absolute(c.url.pathname + c.url.search);
  const key = kind === "journal" ? null : JSON.stringify([u.id, u.username, kind, period, from, self]);
  const now = Date.now();
  if (key !== null) {
    const cached = feedCache.get(key);
    if (cached && cached.expiresAt > now) return feedResponse(c.req, cached);
    feedCache.delete(key);
  }

  const base = userUrl(u.username);
  const items: FeedItem[] = [];
  let link = base;
  if (kind === "journal") {
    link += "/journal";
    for (const post of await journalsOf(u.id, 30, 0)) {
      const url = absolute(`${base}/journal/${post.id}`);
      items.push({ id: url, title: post.title, link: url, description: post.body, published: post.createdAt });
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
  const body = rss({
    title,
    link: absolute(link),
    self,
    description: title,
    items,
  });
  const etag = `"${new Bun.CryptoHasher("sha256").update(body).digest("hex")}"`;
  const feed = { body, etag, expiresAt: now + FEED_TTL_MS };
  if (key !== null && (feedCache.get(key)?.expiresAt ?? 0) < feed.expiresAt) {
    if (feedCache.size >= MAX_CACHED_FEEDS && !feedCache.has(key)) feedCache.delete(feedCache.keys().next().value!);
    feedCache.set(key, feed);
  }
  return feedResponse(c.req, feed);
});
