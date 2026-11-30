import { mbidOfAlbum, mbidOfArtist } from "../corrections/service";
import { count as imageCount } from "../images/gallery";
import { counts, series, topTracks, type Scope } from "../listening/repo";
import { similarArtists, similarTracks } from "../recommend/service";
import { shoutCount } from "../shouts/repo";
import { myTags, topTags } from "../tags/repo";
import { now } from "../util";
import { latestWiki } from "../wiki/repo";
import type { AlbumPage, ArtistPage, ArtistSimilar, TrackPage, TrendPoint } from "../../shared/catalog";
import * as repo from "./repo";
import { wantBare } from "../metadata/wanted";

const WEEK = 604800;
// weeks start on Monday; the epoch fell on a Thursday
const SHIFT = 259200;

/** Plays per week, oldest first, with empty weeks included. */
async function trend(scope: Scope, weeks = 26): Promise<TrendPoint[]> {
  const end = Math.floor((now() + SHIFT) / WEEK);
  const first = end - weeks + 1;
  const rows = await series({ ...scope, from: first * WEEK - SHIFT }, "week");
  const plays = new Map(rows.map((r) => [Number(r.k), r.c]));
  return Array.from({ length: weeks }, (_, i) => ({
    start: (first + i) * WEEK - SHIFT,
    count: plays.get(first + i) || 0,
  }));
}

export async function artistPage(a: repo.Artist, viewerId: number | undefined): Promise<ArtistPage> {
  const artistId = a.id;
  const requestedAt = now();
  const [stats, weekTracks, userStats, tracks] = await Promise.all([
    counts({ artistId }),
    topTracks({ artistId, from: requestedAt - 7 * 86400, global: true }, 1),
    viewerId ? counts({ artistId, userId: viewerId }) : null,
    topTracks({ artistId, viewerId, global: true }, 10),
  ]);
  const [tags, viewerTags, wiki, similar] = await Promise.all([
    topTags("artist", artistId, 8),
    myTags(viewerId, "artist", artistId),
    latestWiki("artist", artistId),
    similarArtists(artistId, 6),
  ]);
  const [albums, singles, latestAlbum] = await Promise.all([
    repo.popularAlbums(artistId, false, 8),
    repo.popularAlbums(artistId, true, 4),
    repo.latestAlbum(artistId),
  ]);
  const [albumCount, trackCount, images, artistTrend] = await Promise.all([
    repo.albumCount(artistId, false),
    repo.trackCount(artistId),
    imageCount("artist", artistId),
    trend({ artistId }),
  ]);
  const [topListeners, events, shouts] = await Promise.all([
    repo.topListeners("artist", artistId, 8),
    repo.eventsWithArtist(artistId, requestedAt - 86400, viewerId ?? 0, 4),
    shoutCount("artist", artistId),
  ]);

  return {
    id: a.id,
    name: a.name,
    mbid: mbidOfArtist(a.name) || a.mbid || "",
    spotifyId: a.spotifyId || "",
    image: a.imageId,
    listeners: stats.listeners,
    playcount: stats.playcount,
    userPlaycount: userStats?.playcount ?? 0,
    tags,
    myTags: viewerTags,
    wiki,
    similar,
    topTracks: tracks.items,
    topAlbums: wantBare("album", albums, (r) => r.id),
    topSingles: wantBare("album", singles, (r) => r.id),
    latestAlbum,
    weekTrack: weekTracks.items[0] ?? null,
    albumCount,
    trackCount,
    imageCount: images,
    trend: artistTrend,
    topListeners,
    events,
    shoutCount: shouts,
  };
}

export async function similarWithTags(artistId: number): Promise<ArtistSimilar["items"]> {
  const out: ArtistSimilar["items"] = [];
  for (const s of await similarArtists(artistId, 40)) {
    const tags = await topTags("artist", s.id, 3);
    out.push({ ...s, tags: tags.map((t) => t.name) });
  }
  return out;
}

export async function albumPage(al: repo.AlbumWithArtist, viewerId: number): Promise<AlbumPage> {
  const [
    stats,
    artist,
    trackRows,
    images,
    userStats,
    tags,
    viewerTags,
    wiki,
    otherAlbums,
    albumTrend,
    topListeners,
    shouts,
  ] = await Promise.all([
    counts({ albumId: al.id }),
    repo.findItem("artist", al.artistId),
    repo.trackList(al.id, viewerId),
    imageCount("album", al.id),
    viewerId ? counts({ albumId: al.id, userId: viewerId }) : null,
    topTags("album", al.id, 8),
    myTags(viewerId, "album", al.id),
    latestWiki("album", al.id),
    repo.otherAlbums(al.artistId, al.id, 6),
    trend({ albumId: al.id }),
    repo.topListeners("album", al.id, 8),
    shoutCount("album", al.id),
  ]);

  const artistImage = artist?.imageId ?? null;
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
    userPlaycount: userStats?.playcount ?? 0,
    tags,
    myTags: viewerTags,
    wiki,
    tracks,
    duration: tracks.reduce((sum, t) => sum + t.duration, 0),
    otherAlbums: wantBare("album", otherAlbums, (r) => r.id),
    trend: albumTrend,
    topListeners,
    shoutCount: shouts,
  };
}

export async function trackPage(t: repo.TrackWithArtist, viewerId: number): Promise<TrackPage> {
  const id = t.id;
  const [
    stats,
    guests,
    userPlaycount,
    loved,
    loves,
    tags,
    viewerTags,
    wiki,
    albums,
    similar,
    weekly,
    listeners,
    shouts,
  ] = await Promise.all([
    counts({ trackId: id }),
    repo.guestsOn(id),
    viewerId ? repo.trackPlaysBy(id, viewerId) : 0,
    repo.hasLoved(viewerId, id),
    repo.loveCount(id),
    topTags("track", id, 8),
    myTags(viewerId, "track", id),
    latestWiki("track", id),
    repo.albumsWithTrack(id, t.artist),
    similarTracks(id, t.artistId, viewerId, 10),
    trend({ trackId: id }),
    repo.topListeners("track", id, 8),
    shoutCount("track", id),
  ]);

  return {
    id,
    title: t.title,
    artist: t.artist,
    guests,
    duration: t.duration,
    album: t.albumTitle,
    image: t.albumImage,
    artistImage: t.artistImage,
    listeners: stats.listeners,
    playcount: stats.playcount,
    userPlaycount,
    loved,
    loves,
    tags,
    myTags: viewerTags,
    wiki,
    albums: wantBare("album", albums, (r) => r.id),
    similar,
    trend: weekly,
    topListeners: listeners,
    shoutCount: shouts,
  };
}
