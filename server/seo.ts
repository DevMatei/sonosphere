import en from "../shared/i18n/en";
import { LEADER_BOARDS, type LeaderBoard } from "../shared/home";
import { format } from "../shared/i18n/core";
import { albumUrl, artistUrl, dec, tagUrl, trackUrl, userUrl } from "../shared/paths";
import {
  ARTIST_TABS,
  artistTitle,
  fullTitle,
  journalTitle,
  releaseTitle,
  searchTitle,
  tagTitle,
  TITLES,
  USER_TABS,
  userTitle,
} from "../shared/titles";
import { requireAlbum, requireArtist, requireTag, requireTrack } from "./catalog/service";
import { eventDetails, listEvents } from "./events/repo";
import { HttpError } from "./http";
import { findJournal } from "./journals/repo";
import { getJson, setJson } from "./kv";
import { SITE_URL } from "./mail";
import { findPlaylist } from "./playlists/repo";
import { findByName, type User } from "./users/repo";
import { canSee, canSeeCharts } from "./users/service";
import { featureCatalog } from "../shared/i18n/features";

export const landing = {
  "/": [
    TITLES.guestHome,
    "Scrobble the music you play, explore your listening history, and discover artists through community charts and recommendations.",
  ],
  "/charts": [TITLES.charts, "Explore the artists, albums, and tracks the Sonosphere community is listening to."],
  "/leaderboards": [
    TITLES.leaderboards,
    "See who listened the most this week, month, year, and all time on Sonosphere.",
  ],
  "/charts/maker": [TITLES.chartMaker, "Make an album or artist chart from your Sonosphere listening history."],
  "/events": [TITLES.events, "Find upcoming concerts and festivals, browse lineups, and see who’s going."],
  "/help": [
    TITLES.help,
    "Set up scrobbling to Sonosphere from Spotify, Pano Scrobbler, and other Last.fm-compatible players.",
  ],
  "/developers": [
    TITLES.developers,
    "Build with the Sonosphere API. Find authentication, scrobbling, and Last.fm compatibility documentation.",
  ],
  "/terms": [TITLES.terms, "Read the terms for using Sonosphere."],
  "/changelog": [TITLES.changelog, "Read about the latest updates and fixes to Sonosphere."],
  "/privacy": [
    TITLES.privacy,
    "Learn what data Sonosphere collects and how it handles your account and listening history.",
  ],
  "/guidelines": [TITLES.guidelines, "Read the guidelines for participating in the Sonosphere community."],
} as const;

const accountPages: Record<string, string> = {
  login: TITLES.login,
  join: TITLES.join,
  forgot: TITLES.forgot,
  reset: TITLES.reset,
  verify: TITLES.verify,
  settings: TITLES.settings,
  inbox: TITLES.inbox,
  messages: TITLES.messages,
  moderation: TITLES.moderation,
  admin: TITLES.moderation,
  recommended: TITLES.recommended,
  scrobble: TITLES.scrobble,
  import: TITLES.import,
  connect: TITLES.connect,
  welcome: TITLES.welcome,
};
const artistTabs: Record<string, string> = {
  "+tracks": "tracks",
  "+albums": "albums",
  "+similar": "similar",
  "+images": "images",
  "+wiki": "wiki",
  "+listeners": "listeners",
  "+shoutbox": "shoutbox",
  "+wall": "shoutbox",
};
const userAliases: Record<string, string> = { wall: "shoutbox", earworms: "obsessions", soundalikes: "neighbours" };
const LEADER_TITLE_KEYS = {
  hours: "leaderHours",
  scrobbles: "leaderScrobbles",
  artists: "leaderArtists",
  fans: "leaderDevoted",
  loves: "leaderLoves",
} as const satisfies Record<LeaderBoard, keyof typeof en.music>;
const own = (map: object, key: string) => Object.hasOwn(map, key);

const CACHE_LIMIT = 1024;
// Long user-authored text stays out of the cache.
const CACHE_MAX_KEY = 512;

function boundedCache<K, V>(limit: number) {
  const entries = new Map<K, V>();
  return {
    get(key: K): V | undefined {
      const value = entries.get(key);
      if (value === undefined) return undefined;
      entries.delete(key);
      entries.set(key, value);
      return value;
    },
    set(key: K, value: V): void {
      entries.delete(key);
      entries.set(key, value);
      if (entries.size > limit) entries.delete(entries.keys().next().value!);
    },
    delete(key: K): void {
      entries.delete(key);
    },
  };
}

function memoize<T>(compute: (key: string) => T): (key: string) => T {
  const cache = boundedCache<string, T>(CACHE_LIMIT);
  return (key) => {
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    const value = compute(key);
    if (key.length <= CACHE_MAX_KEY) cache.set(key, value);
    return value;
  };
}

const collapse = (s: string) => Array.from(s.replace(/\s+/g, " ").trim()).slice(0, 180).join("");
const summary = memoize(collapse);
const parseId = (s: string) => (/^\d+$/.test(s) && Number(s) > 0 && Number(s) <= 2147483647 ? Number(s) : 0);
const idOf = memoize(parseId);
const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const escapeText = (s: string) => s.replace(/[&<>"]/g, (c) => HTML_ESCAPES[c]!);
export const escape = memoize(escapeText);
/** Absolute site URL for a local path; external links and protocol-relative URLs stay as they are. */
const absolutePath = (path: string) => (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(path) ? path : `${SITE_URL}${path}`);
export const absolute = memoize(absolutePath);

type Page = {
  title: string;
  description: string;
  path?: string;
  sharePath?: string;
  image?: string | null;
  artwork?: string;
  index?: boolean;
  status?: number;
  schema?: Record<string, unknown>;
  /** RSS feeds to announce, so readers that don't run scripts can find them. */
  feeds?: { title: string; href: string }[];
  links?: [href: string, label: string][];
};
const missing: Page = {
  title: TITLES.notFound,
  description: "This page could not be found on Sonosphere.",
  status: 404,
};
// A route the SEO map doesn't model can still be a real client-side page; it renders normally or shows the SPA's 404.
const unknownRoute: Page = { ...missing, status: undefined };
const account = (title: string): Page => ({ title, description: "Log in to Sonosphere to use this feature." });
const musicGroup = (name: string) => ({ "@type": "MusicGroup", name, url: absolute(artistUrl(name)) });

async function lookup(url: URL, resolvedUser?: User | null): Promise<Page> {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const key = path.toLowerCase() === "/music" ? "/charts" : path.toLowerCase();
  if (own(landing, key)) {
    const [title, description] = landing[key as keyof typeof landing];
    return {
      title,
      description,
      path: key,
      index: true,
      schema: key === "/" ? { "@type": "WebSite", name: "Sonosphere" } : undefined,
    };
  }
  if (key === "/search") {
    const query = summary(url.searchParams.get("q") || "");
    return {
      title: searchTitle(query),
      description: "Search for artists, albums, tracks, and listeners on Sonosphere.",
      path: query ? `/search?${new URLSearchParams({ q: query })}` : "/search",
    };
  }
  const [, section, first = "", second = "", third = "", fourth = "", ...rest] = path.split("/");
  const family = section.toLowerCase();
  const tab = second.toLowerCase();
  const extra = third.toLowerCase();
  if (
    family === "admin" ||
    (own(accountPages, family) &&
      (!first ||
        (family === "settings" && !second) ||
        (family === "join" && first.toLowerCase() === "oauth" && !second) ||
        (family === "messages" && !third && (!second || ["to", "g"].includes(first.toLowerCase())))))
  )
    return account(accountPages[family]);
  if (key === "/events/add") return account(TITLES.addEvent);
  if (!first || rest.length) return unknownRoute;

  if (family === "leaderboards" && !second) {
    const board = LEADER_BOARDS.find((b) => b === first);
    if (!board) return missing;
    const title = en.music[LEADER_TITLE_KEYS[board]];
    return {
      title: format("en", en.common.titleSubpage, { name: TITLES.leaderboards, tab: title }),
      description: `See the Sonosphere listeners on the ${title.toLowerCase()} leaderboard.`,
      path: `/leaderboards/${board}`,
      index: true,
    };
  }

  if (family === "music") {
    // React Router decodes each segment before the catalog's legacy plus decoding.
    const name = (segment: string) => dec(decodeURIComponent(segment));
    if (second === "_" && third && (!fourth || fourth.toLowerCase() === "+wiki")) {
      const t = await requireTrack(name(first), name(third));
      const album = t.albumTitle;
      const links: Page["links"] = [[artistUrl(t.artist), t.artist]];
      if (album !== null) links.push([albumUrl(t.artist, album), album]);
      return {
        title: releaseTitle(t.title, t.artist, !!fourth),
        description: `Discover “${t.title}” by ${t.artist}${album !== null ? ` from ${album}` : ""}. See listening stats, tags, and similar tracks.`,
        path: trackUrl(t.artist, t.title),
        index: !fourth,
        links,
        image: t.albumImage ?? t.artistImage,
        artwork: t.albumImage ? `Cover art for ${album}` : `Image of ${t.artist}`,
        schema: {
          "@type": "MusicRecording",
          name: t.title,
          byArtist: musicGroup(t.artist),
          ...(album !== null && {
            inAlbum: { "@type": "MusicAlbum", name: album, url: absolute(albumUrl(t.artist, album)) },
          }),
        },
      };
    }
    const artistTab = own(artistTabs, tab) ? artistTabs[tab] : undefined;
    const artistPhoto = artistTab === "images" && !!third && !fourth;
    if (!second || (artistTab && !third) || artistPhoto) {
      const a = await requireArtist(name(first));
      const bio = tab === "+wiki";
      return {
        title: artistTitle(a.name, artistTab),
        description: artistTab
          ? `Explore ${ARTIST_TABS[artistTab]!.toLowerCase()} for ${a.name} on Sonosphere.`
          : `Explore ${a.name}’s top tracks, albums, similar artists, and listening stats on Sonosphere.`,
        path: artistPhoto
          ? `${artistUrl(a.name)}/+images/${third}`
          : artistUrl(a.name) + (artistTab && !bio ? (tab === "+wall" ? "/+shoutbox" : `/${tab}`) : ""),
        index: !artistTab,
        image: a.imageId,
        artwork: `Image of ${a.name}`,
        schema: musicGroup(a.name),
      };
    }
    const albumPhoto = extra === "+images" && !!fourth;
    if ((!fourth && (!third || extra === "+wiki" || extra === "+images")) || (albumPhoto && !rest.length)) {
      const a = await requireAlbum(name(first), name(second));
      return {
        title: releaseTitle(a.title, a.artist, extra === "+wiki"),
        description: `Explore ${a.title} by ${a.artist}, including its tracklist, listening stats, and community tags.`,
        path: albumPhoto ? `${albumUrl(a.artist, a.title)}/+images/${fourth}` : albumUrl(a.artist, a.title),
        index: !third,
        links: [[artistUrl(a.artist), a.artist]],
        image: a.imageId ?? a.artistImage,
        artwork: a.imageId ? `Cover art for ${a.title}` : `Image of ${a.artist}`,
        schema: { "@type": "MusicAlbum", name: a.title, byArtist: musicGroup(a.artist) },
      };
    }
  }
  if (family === "tag" && (!second || (tab === "+wiki" && !third))) {
    const tag = await requireTag(dec(decodeURIComponent(first)));
    return {
      title: tagTitle(tag.name, !!second),
      description: `Discover artists, albums, and tracks tagged ${tag.name} by Sonosphere listeners.`,
      path: tagUrl(tag.name),
      index: !second,
    };
  }
  if (family === "event" && !second) {
    const id = idOf(first);
    if (!id) return missing;
    const [[event], details] = await Promise.all([listEvents({ id }, undefined, "asc", 1), eventDetails(id)]);
    if (!event) return missing;
    const place = [event.venue, event.city, event.country].filter(Boolean).join(", ");
    const performer = event.artists.find((artist) => artist.image);
    const starts = new Date(event.startsAt * 1000);
    return {
      title: event.title,
      description:
        summary(details?.description ?? "") || `See the lineup and event details for ${event.title} at ${place}.`,
      path: `/event/${event.id}`,
      index: true,
      image: performer?.image,
      artwork: performer ? `Image of ${performer.name}` : undefined,
      schema: Number.isFinite(starts.getTime())
        ? {
            "@type": "Event",
            name: event.title,
            // schema.org takes a bare date when the time isn't known
            startDate: event.timeKnown
              ? starts.toISOString()
              : starts.toLocaleDateString("en-CA", { timeZone: event.timezone ?? "UTC" }),
            performer: event.artists.map((artist) => musicGroup(artist.name)),
            location: {
              "@type": "Place",
              name: event.venue,
              address: { "@type": "PostalAddress", addressLocality: event.city, addressCountry: event.country },
            },
          }
        : undefined,
    };
  }
  if (family === "playlist" && !second) {
    const id = idOf(first);
    const playlist = id ? await findPlaylist(id) : null;
    if (!playlist || playlist.banned) return missing;
    return {
      title: playlist.title,
      description: summary(playlist.description) || "Explore this community playlist on Sonosphere.",
      path: `/playlist/${playlist.id}`,
      index: true,
      schema: { "@type": "MusicPlaylist", name: playlist.title },
    };
  }
  if (family === "user") {
    const canonicalTab = own(userAliases, tab) ? userAliases[tab] : tab;
    const libraryArtist = canonicalTab === "library" && extra === "music" && !!fourth;
    const journalPost = canonicalTab === "journal" && !!idOf(third);
    if (
      canonicalTab === "journal" &&
      ((extra === "new" && !fourth) || (journalPost && fourth.toLowerCase() === "edit"))
    )
      return account(TITLES.editJournal);
    if (
      second &&
      (!own(USER_TABS, canonicalTab) ||
        !(
          libraryArtist ||
          (!fourth &&
            (!third ||
              canonicalTab === "library" ||
              canonicalTab === "listening-report" ||
              (canonicalTab === "full-orbit" && /^\d{4}$/.test(third)) ||
              journalPost))
        ))
    )
      return missing;
    const user = resolvedUser === undefined ? await findByName(decodeURIComponent(first)) : resolvedUser;
    if (!user || user.banned) return missing;
    if (user.suspended || !canSee(user, null))
      return { title: TITLES.profile, description: "View this listener’s profile on Sonosphere." };
    const base = userUrl(user.username);
    if (journalPost) {
      const post = await findJournal(idOf(third));
      if (!post || post.userId !== user.id) return missing;
      return {
        title: journalTitle(post.title, user.username),
        description: summary(post.body),
        path: `${base}/journal/${post.id}`,
        index: true,
      };
    }
    const subpage = second ? USER_TABS[canonicalTab]! : TITLES.profile;
    const labels = featureCatalog("en");
    const publicCharts = canSeeCharts(user, null);
    const charts = publicCharts ? (["artists", "albums", "tracks"] as const) : [];
    const kinds = [...(["journal", "recent"] as const), ...charts];
    const feeds = kinds.map((kind) => ({
      title: `${user.username}: ${labels[kind]}`,
      href: `/api/feeds/${encodeURIComponent(user.username)}/${kind}`,
    }));
    const suffix = third
      ? libraryArtist
        ? `/music/${fourth}`
        : `/${encodeURIComponent(decodeURIComponent(third))}`
      : "";
    return {
      title: userTitle(user.username, second ? canonicalTab : ""),
      description: `Explore ${user.username}’s ${second ? subpage.toLowerCase() : "listening activity and music library"} on Sonosphere.`,
      path: second ? `${base}/${canonicalTab}${suffix}` : base,
      index: !second,
      image: user.imageId,
      artwork: `${user.username}’s profile picture`,
      feeds: second ? undefined : feeds,
      links: !second && publicCharts ? [[`${base}/library`, USER_TABS.library!]] : undefined,
    };
  }
  return unknownRoute;
}

const PAGE_SEO_TTL = 2 * 60 * 1000;
const CATALOG_PAGE_SEO_TTL = 15 * 60 * 1000;
const SEO_PAGE_PREFIX = "seo:page:";
const pageSeoCache = boundedCache<string, { page: Page; expires: number }>(CACHE_LIMIT);
const pendingCataloguePages = new Map<string, Promise<Page>>();
const defaultPage: Page = { title: "Sonosphere", description: landing["/"][1] };
const isCatalogueKey = (key: string) => /^\/(?:music|tag)\//i.test(key);
const pageTtl = (key: string) => (isCatalogueKey(key) ? CATALOG_PAGE_SEO_TTL : PAGE_SEO_TTL);

function pageKey(url: URL): string {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  return path.toLowerCase() === "/search" ? `/search?q=${summary(url.searchParams.get("q") || "")}` : path;
}

async function cachedPage(key: string): Promise<Page | undefined> {
  const cached = pageSeoCache.get(key);
  if (cached) {
    if (cached.expires > Date.now()) return cached.page;
    pageSeoCache.delete(key);
  }
  const page = await getJson<Page>(SEO_PAGE_PREFIX + key);
  if (!page) return undefined;
  pageSeoCache.set(key, { page, expires: Date.now() + pageTtl(key) });
  return page;
}

export async function pageSeo(url: URL, signedIn: boolean, resolvedUser?: User | null): Promise<Page> {
  if (signedIn) return defaultPage;
  const key = pageKey(url);
  if (!isCatalogueKey(key)) return resolvePageSeo(url, key, resolvedUser);
  const running = pendingCataloguePages.get(key);
  if (running) return running;
  const page = resolvePageSeo(url, key, resolvedUser).finally(() => pendingCataloguePages.delete(key));
  pendingCataloguePages.set(key, page);
  return page;
}

async function resolvePageSeo(url: URL, key: string, resolvedUser?: User | null): Promise<Page> {
  // Profile links must reflect the current visibility settings.
  const profile = /^\/user\/[^/]+$/i.test(key);
  const cached = profile ? undefined : await cachedPage(key);
  if (cached) return cached;
  try {
    const page = await lookup(url, resolvedUser);
    if (!page.index && page.path && /\/\+wiki\/*$/i.test(url.pathname)) page.sharePath = `${page.path}/+wiki`;
    if (!profile && !page.status) {
      const ttl = pageTtl(key);
      pageSeoCache.set(key, { page, expires: Date.now() + ttl });
      await setJson(SEO_PAGE_PREFIX + key, page, ttl);
    }
    return page;
  } catch (error) {
    if (error instanceof URIError || (error instanceof HttpError && error.status === 404)) return missing;
    console.error("Could not resolve page metadata", error);
    return defaultPage;
  }
}

export function seoHead(page: Page, nonce: string): string {
  const title = fullTitle(page.title);
  const description = summary(page.description);
  const url = page.path ? absolute(page.path) : undefined;
  const customImage = page.image && /^[a-f0-9]{32}$/.test(page.image);
  const image = absolute(customImage ? `/api/image/${page.image}` : "/assets/social-card.png");
  const alt = customImage ? page.artwork || page.title : "Sonosphere - Track what you love";
  const og = {
    title,
    description,
    type: "website",
    site_name: "Sonosphere",
    locale: "en_US",
    url: page.sharePath ? absolute(page.sharePath) : url,
    image,
    "image:alt": alt,
    ...(!customImage && { "image:type": "image/png", "image:width": "1200", "image:height": "630" }),
  };
  const twitter = {
    card: customImage ? "summary" : "summary_large_image",
    title,
    description,
    image,
    "image:alt": alt,
  };
  const meta = (attr: "name" | "property", name: string, content: string) =>
    `<meta ${attr}="${name}" content="${escape(content)}" data-seo>`;
  return [
    `<title>${escape(title)}</title>`,
    meta("name", "description", description),
    meta("name", "robots", page.index ? "index, follow, max-image-preview:large" : "noindex, follow"),
    url && `<link rel="canonical" href="${escape(url)}" data-seo>`,
    (page.path === "/help" || page.path === "/developers") &&
      `<link rel="alternate" type="text/markdown" href="${escape(`${url}.md`)}" data-seo>`,
    ...(page.feeds ?? []).map(
      (f) =>
        `<link rel="alternate" type="application/rss+xml" title="${escape(f.title)}" href="${escape(absolute(f.href))}" data-seo>`
    ),
    ...Object.entries(og).flatMap(([key, value]) => (value ? [meta("property", `og:${key}`, value)] : [])),
    ...Object.entries(twitter).map(([key, value]) => meta("name", `twitter:${key}`, value)),
    page.index &&
      page.schema &&
      `<script nonce="${nonce}" type="application/ld+json" data-seo>${JSON.stringify({ "@context": "https://schema.org", ...page.schema, url, description, ...(customImage && { image }) }).replace(/</g, "\\u003c")}</script>`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function seoContent(page: Page): string {
  if (!page.index) return "";
  const links: NonNullable<Page["links"]> = [
    ...(page.links ?? []),
    ["/", "Sonosphere"],
    ["/charts", "Music charts"],
    ["/events", "Concerts and events"],
    ["/developers", "Developer API"],
  ];
  const navigation = links.map(([href, label]) => `<p><a href="${escape(href)}">${escape(label)}</a></p>`).join("");
  return `<main class="seo-content"><h1>${escape(page.title)}</h1><p>${escape(page.description)}</p><nav aria-label="Explore Sonosphere">${navigation}</nav></main>`;
}
