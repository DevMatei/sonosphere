import type { SpotifyPlaying } from "../../shared/spotify";

export type Fetched = Omit<SpotifyPlaying, "ageMs"> & { at: number };
export type PositionFetch = { generation: string; promise: Promise<Fetched | null> };
type PlaybackLink = { userId: number; spotifyId: string; createdAt: number; broken: string | null };

export const isPlaybackCurrent = (link: PlaybackLink, current: PlaybackLink | null) =>
  !!current &&
  link.userId === current.userId &&
  link.spotifyId === current.spotifyId &&
  link.createdAt === current.createdAt &&
  !current.broken;

export const playbackGeneration = (link: { spotifyId: string; createdAt: number }) =>
  `${link.spotifyId}:${link.createdAt}`;
export const mirroredKey = (userId: number) => `spotify-playing:${userId}`;

export class PlaybackCache {
  private entries = new Map<number, PositionFetch>();

  peek(userId: number): PositionFetch | undefined {
    return this.entries.get(userId);
  }

  get(userId: number, generation: string): PositionFetch | undefined {
    const entry = this.peek(userId);
    return entry?.generation === generation ? entry : undefined;
  }

  set(userId: number, generation: string, promise: Promise<Fetched | null>): PositionFetch {
    const entry = { generation, promise };
    this.entries.set(userId, entry);
    return entry;
  }

  delete(userId: number): void {
    this.entries.delete(userId);
  }

  isCurrent(userId: number, entry: PositionFetch): boolean {
    return this.entries.get(userId) === entry;
  }
}

export async function invalidatePlayback(
  userId: number,
  cache: PlaybackCache,
  take: (key: string) => Promise<unknown>,
  clear: (userId: number, trackId: number) => Promise<void>
): Promise<void> {
  cache.delete(userId);
  const trackId = await take(mirroredKey(userId));
  if (typeof trackId === "number") await clear(userId, trackId);
}
