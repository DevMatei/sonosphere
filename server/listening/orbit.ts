import { and, asc, count, eq, gt, gte, lt } from "drizzle-orm";
import { db } from "../db/client";
import { albums, artists, scrobbles, tracks, userArtists, users } from "../db/schema";
import { playImage } from "../catalog/art";
import { neighbours } from "../recommend/service";
import { openListener } from "../users/repo";
import { first } from "../util";
import { chartEligible } from "./ranking";
import type { OrbitExtras } from "../../shared/orbit";

// below this many listeners a "top x%" reads as noise
const MIN_LISTENERS = 10;

async function firstTrack(userId: number, from: number, to: number) {
  return (
    (await first(
      db
        .select({ title: tracks.title, artist: artists.name, image: playImage(), playedAt: scrobbles.playedAt })
        .from(scrobbles)
        .innerJoin(tracks, eq(tracks.id, scrobbles.trackId))
        .innerJoin(artists, eq(artists.id, scrobbles.artistId))
        .leftJoin(albums, eq(albums.id, scrobbles.albumId))
        .where(and(eq(scrobbles.userId, userId), gte(scrobbles.playedAt, from), lt(scrobbles.playedAt, to)))
        .orderBy(asc(scrobbles.playedAt))
        .limit(1)
    )) ?? null
  );
}

async function topPercent(userId: number, artistId: number): Promise<number | null> {
  const mine = await first(
    db
      .select({ plays: userArtists.plays })
      .from(userArtists)
      .where(and(eq(userArtists.userId, userId), eq(userArtists.artistId, artistId)))
  );
  if (!mine) return null;
  const open = and(eq(userArtists.artistId, artistId), openListener(), chartEligible());
  const [total, above] = await Promise.all([
    first(db.select({ n: count() }).from(userArtists).innerJoin(users, eq(users.id, userArtists.userId)).where(open)),
    first(
      db
        .select({ n: count() })
        .from(userArtists)
        .innerJoin(users, eq(users.id, userArtists.userId))
        .where(and(open, gt(userArtists.plays, mine.plays)))
    ),
  ]);
  const n = total?.n ?? 0;
  if (n < MIN_LISTENERS) return null;
  return Math.max(1, Math.ceil((((above?.n ?? 0) + 1) / n) * 100));
}

export async function orbitExtras(
  userId: number,
  from: number,
  to: number,
  topArtistId: number | null,
  withTwin: boolean
): Promise<OrbitExtras> {
  const [intro, percent, twins] = await Promise.all([
    firstTrack(userId, from, to),
    topArtistId ? topPercent(userId, topArtistId) : null,
    withTwin ? neighbours(userId, 1) : [],
  ]);
  const twin = twins[0];
  return {
    firstTrack: intro,
    topPercent: percent,
    twin: twin
      ? {
          username: twin.username,
          image: twin.image,
          match: twin.match,
          shared: twin.shared.slice(0, 3).map((a) => a.name),
        }
      : null,
  };
}
