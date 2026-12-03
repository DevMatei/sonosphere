import { DISCORD_INVITE } from "./discord";

export const enc = (s: string) =>
  encodeURIComponent(s.replace(/[%+]/g, (c) => encodeURIComponent(c))).replace(/%20/g, "+");
export const dec = (s: string | undefined) => {
  const t = (s || "").replace(/\+/g, " ");
  try {
    return decodeURIComponent(t);
  } catch {
    return t;
  }
};
export const artistUrl = (artist: string) => `/music/${enc(artist)}`;
export const albumUrl = (artist: string, album: string) => `/music/${enc(artist)}/${enc(album)}`;
export const trackUrl = (artist: string, track: string) => `/music/${enc(artist)}/_/${enc(track)}`;
export const userUrl = (name: string) => `/user/${encodeURIComponent(name)}`;
export const scrobbleAnchor = (id: number) => `scrobble-${id}`;
export const scrobbleUrl = (name: string, id: number) => `${userUrl(name)}/library#${scrobbleAnchor(id)}`;
export const SHORT_KINDS = { a: "artist", r: "album", t: "track" } as const;
export const shortUrl = (path: string) => `https://sonosp.here/${path}`;
/** Short links that aren't usernames, so no one can sign up as them. */
export const SHORT_PAGES: Record<string, string> = { discord: DISCORD_INVITE };
export const shortMusicUrl = (letter: keyof typeof SHORT_KINDS, id: number) => shortUrl(`${letter}/${id.toString(36)}`);
/** By account id, so the link follows renames and never lands on whoever takes the old name. */
export const shortUserUrl = (id: number) => shortUrl(`u/${id.toString(36)}`);
export const tagUrl = (tag: string) => `/tag/${enc(tag)}`;
