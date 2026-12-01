import { mbidOfAlbum, mbidOfArtist } from "../corrections/service";
import { count as imageCount } from "../images/gallery";
import { exclusive, getJson, setJson } from "../kv";
import { counts, series, topTracks, type Scope } from "../listening/repo";
import { similarArtists, similarTracks } from "../recommend/service";
import { catalogShoutCount } from "../shouts/repo";
import { myTags, topTagNamesByItem, topTags } from "../tags/repo";
import { now } from "../util";
import { latestWiki } from "../wiki/repo";
import type { AlbumPage, ArtistPage, ArtistSimilar, TrackPage, TrendPoint } from "../../shared/catalog";
import type { Counts } from "../../shared/listening";
import * as repo from "./repo";
import { wantBare } from "../metadata/wanted";

const WEEK = 604800;
// weeks start on Monday; the epoch fell on a Thursday
const SHIFT = 259200;
const EXTRAS_TTL = 15 * 60_000;
const COUNTS_TTL = 60_000;
const TREND_TTL = 5 * 60_000;

type PageExtras = {
  wiki: Awaited<ReturnType<typeof latestWiki>>;
  images: number;
};

const extrasPending = new Map<string, Promise<PageExtras>>();

/** Wiki text and gallery size change rarely, so repeated views share one lookup. */
async function pageExtras(kind: "artist" | "album", id: number): Promise<PageExtras> {
  const key = `catalog-extras:${kind}:${id}`;
  const inflight = extrasPending.get(key);
  if (inflight) return inflight;

  const cached = await getJson<PageExtras>(key);
  if (cached) return cached;
  const started = extrasPending.get(key);
  if (started) return started;

  const load = (async () => {
    const [wiki, images] = await Promise.all([latestWiki(kind, id), imageCount(kind, id)]);
    const extras = { wiki, images };
    await setJson(key, extras, EXTRAS_TTL);
    return extras;
  })();
  extrasPending.set(key, load);
  try {
    return await load;
  } finally {
    extrasPending.delete(key);
  }
}

/** Plays per week, oldest first, with empty weeks included. */
async function trend(scope: Scope, weeks = 26): Promise<TrendPoint[]> {
  const key = `catalog-trend:${weeks}:${JSON.stringify(scope)}`;
  const cached = await getJson<TrendPoint[]>(key);
  if (cached) return cached;

  const end = Math.floor((now() + SHIFT) / WEEK);
  const first = end - weeks + 1;
  const rows = await series({ ...scope, from: first * WEEK - SHIFT }, "week");
  const plays = new Map(rows.map((r) => [Number(r.k), r.c]));
  const points = Array.from({ length: weeks }, (_, i) => ({
    start: (first + i) * WEEK - SHIFT,
    count: plays.get(first + i) || 0,
  }));
  await setJson(key, points, TREND_TTL);
  return points;
}

/** Page totals move slowly enough that a minute of reuse keeps bursts off the pool. */
async function cachedCounts(scope: Scope, knownBase?: { l: number; p: number }): Promise<Counts> {
  const key = `catalog-counts:${JSON.stringify(scope)}`;
  const cached = await getJson<Counts>(key);
  if (cached) return cached;

  const value = await counts(scope, knownBase);
  await setJson(key, value, COUNTS_TTL);
  return value;
}

export async function artistPage(a: repo.Artist, viewerId: number | undefined): Promise<ArtistPage> {
  const albums = repo.albumAggregates(a.id);
  const [
    stats,
    viewerStats,
    weekTracks,
    top,
    trendPoints,
    listeners,
    popular,
    singles,
    latest,
    albumTotal,
    trackTotal,
    images,
    tags,
    mine,
    wiki,
    similar,
    events,
    shouts,
  ] = await Promise.all([
    counts({ artistId: a.id }, { l: a.baseListeners, p: a.basePlaycount }),
    viewerId ? counts({ artistId: a.id, userId: viewerId }) : null,
    topTracks({ artistId: a.id, from: now() - 7 * 86400, global: true }, 1),
    topTracks({ artistId: a.id, viewerId, global: true }, 10),
    trend({ artistId: a.id }),
    repo.topListeners("artist", a.id, 8),
    repo.popularAlbums(a.id, false, 8, albums),
    repo.popularAlbums(a.id, true, 4, albums),
    repo.latestAlbum(a.id, a.name),
    repo.albumCount(a.id, false),
    repo.trackCount(a.id),
    imageCount("artist", a.id),
    topTags("artist", a.id, 8),
    myTags(viewerId, "artist", a.id),
    latestWiki("artist", a.id),
    similarArtists(a.id, 6),
    repo.eventsWithArtist(a.id, now() - 86400, viewerId ?? 0, 4),
    catalogShoutCount("artist", a.id),
  ]);
  return {
    id: a.id,
    name: a.name,
    mbid: mbidOfArtist(a.name) || a.mbid || "",
    spotifyId: a.spotifyId || "",
    image: a.imageId,
    listeners: stats.listeners,
    playcount: stats.playcount,
    userPlaycount: viewerStats?.playcount ?? 0,
    tags,
    myTags: mine,
    wiki,
    similar,
    topTracks: top.items,
    topAlbums: wantBare("album", popular, (r) => r.id),
    topSingles: wantBare("album", singles, (r) => r.id),
    latestAlbum: latest,
    weekTrack: weekTracks.items[0] ?? null,
    albumCount: albumTotal,
    trackCount: trackTotal,
    imageCount: images,
    trend: trendPoints,
    topListeners: listeners,
    events,
    shoutCount: shouts,
  };
}

const SIMILAR_TTL = 10 * 60_000;
const similarPending = new Map<number, Promise<ArtistSimilar["items"]>>();

export async function similarWithTags(artistId: number): Promise<ArtistSimilar["items"]> {
  const key = `similar-artists-with-tags:${artistId}`;
  const cached = await getJson<ArtistSimilar["items"]>(key);
  if (cached) return cached;

  const inflight = similarPending.get(artistId);
  if (inflight) return inflight;

  const load = (async () => {
    const again = await getJson<ArtistSimilar["items"]>(key);
    if (again) return again;

    const refresh = async () => {
      const similar = await similarArtists(artistId, 40);
      const tags = await topTagNamesByItem(
        "artist",
        similar.map((artist) => artist.id),
        3
      );
      const items = similar.map((artist) => ({ ...artist, tags: tags.get(artist.id) ?? [] }));
      await setJson(key, items, SIMILAR_TTL);
      return items;
    };
    return (await exclusive(`similar-tags:${artistId}`, 30_000, refresh)) ?? (await getJson(key)) ?? refresh();
  })();
  similarPending.set(artistId, load);
  try {
    return await load;
  } finally {
    similarPending.delete(artistId);
  }
}

export async function albumPage(al: repo.AlbumWithArtist, viewerId: number): Promise<AlbumPage> {
  const extras = pageExtras("album", al.id);
  const [stats, viewerStats, trackRows, tags, userTags, otherAlbums, trendPoints, listeners, shouts] =
    await Promise.all([
      counts({ albumId: al.id }, { l: al.baseListeners, p: al.basePlaycount }),
      viewerId ? counts({ albumId: al.id, userId: viewerId }) : null,
      repo.trackList(al.id, viewerId),
      topTags("album", al.id, 8),
      myTags(viewerId, "album", al.id),
      repo.otherAlbums(al.artistId, al.id, 6, al.artist),
      trend({ albumId: al.id }),
      repo.topListeners("album", al.id, 8),
      catalogShoutCount("album", al.id),
    ]);
  const { wiki, images } = await extras;
  const { artistImage } = al;
  const tracks = trackRows.map((t) => ({
    position: t.position,
    id: t.id,
    title: t.title,
    duration: t.duration,
    artist: al.artist,
    album: al.title,
    image: al.imageId ?? artistImage,
    playcount: t.playcount,
    listeners: t.listeners,
    loved: t.loved,
  }));
  return {
    id: al.id,
    title: al.title,
    artist: al.artist,
    mbid: mbidOfAlbum(al.artist, al.title) || al.mbid || "",
    image: al.imageId,
    releaseDate: al.releaseDate,
    artistImage,
    imageCount: images,
    listeners: stats.listeners,
    playcount: stats.playcount,
    userPlaycount: viewerStats?.playcount ?? 0,
    tags,
    myTags: userTags,
    wiki,
    tracks,
    listenedTrackCount: trackRows.filter((row) => row.listened).length,
    duration: tracks.reduce((sum, t) => sum + t.duration, 0),
    otherAlbums: wantBare("album", otherAlbums, (r) => r.id),
    trend: trendPoints,
    topListeners: listeners,
    shoutCount: shouts,
  };
}

export async function trackPage(t: repo.TrackWithArtist, viewerId: number): Promise<TrackPage> {
  const [stats, guests, engagement, tags, mine, wiki, albums, similar, weekly, topListeners, shouts] =
    await Promise.all([
      cachedCounts({ trackId: t.id }, { l: t.baseListeners, p: t.basePlaycount }),
      repo.guestsOn(t.id),
      repo.trackEngagement(t.id, viewerId),
      topTags("track", t.id, 8),
      myTags(viewerId, "track", t.id),
      latestWiki("track", t.id),
      repo.albumsWithTrack(t.id, t.artist),
      similarTracks(t.id, t.artistId, viewerId, 10),
      trend({ trackId: t.id }),
      repo.topListeners("track", t.id, 8),
      catalogShoutCount("track", t.id),
    ]);
  return {
    id: t.id,
    title: t.title,
    artist: t.artist,
    guests,
    duration: t.duration,
    album: t.albumTitle,
    image: t.albumImage,
    artistImage: t.artistImage,
    listeners: stats.listeners,
    playcount: stats.playcount,
    userPlaycount: engagement.plays,
    loved: engagement.loved,
    loves: engagement.loves,
    tags,
    myTags: mine,
    wiki,
    albums: wantBare("album", albums, (r) => r.id),
    similar,
    trend: weekly,
    topListeners,
    shoutCount: shouts,
  };
}
