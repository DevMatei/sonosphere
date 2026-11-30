import { asObject, clean, now, rid } from "../util";
import { bad, fail, HttpError, limit } from "../http";
import { seal, unseal } from "../seal";
import * as repo from "./repo";
import { parseServerUrl } from "../music/url";
import { requireReachable } from "../music/reach";
import { pinnedFetch } from "../music/pinned";
import { cachedMatches, forgetMatches, rememberMatches } from "../music/matches";
import { jellyfinAlbumUrl, pickJellyfin } from "../../shared/jellyfin";
import { fetchStream } from "./stream";
import type { JellyfinAuth, JellyfinSource } from "../../shared/jellyfin";
import type { MusicMatch } from "../../shared/music-match";

const VERSION = "1.0.0";
const SEARCHES_PER_HOUR = 240;
const TOKENS_MAX = 1000;

type CachedToken = { token: string; url: string; username: string };
const tokens = new Map<number, CachedToken>();
const loggingIn = new Map<number, Promise<string>>();

export function forgetToken(userId: number): void {
  tokens.delete(userId);
}

function rememberToken(userId: number, url: string, username: string, token: string): void {
  tokens.delete(userId);
  if (tokens.size >= TOKENS_MAX) {
    const oldest = tokens.keys().next().value;
    if (oldest !== undefined) tokens.delete(oldest);
  }
  tokens.set(userId, { token, url, username });
}

const deviceHeader = (deviceId: string) =>
  `MediaBrowser Client="Sonosphere", Device="Web", DeviceId="${deviceId}", Version="${VERSION}"`;

async function login(
  url: string,
  username: string,
  password: string,
  deviceId: string
): Promise<{ token: string; userId: string }> {
  let response: Response;
  try {
    response = await pinnedFetch(`${url}/Users/AuthenticateByName`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: deviceHeader(deviceId) },
      body: JSON.stringify({ Username: username, Pw: password }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    return fail(502, "musicServerUnreachable");
  }
  if (response.status === 401 || response.status === 403) return fail(400, "musicServerAuthFailed");
  if (!response.ok) return fail(502, "musicServerRequestFailed");
  const body = asObject(await response.json().catch(() => null));
  const token = typeof body?.AccessToken === "string" ? body.AccessToken : "";
  const userId = typeof body?.User === "object" && body.User !== null ? asObject(body.User)?.Id : "";
  if (!token || typeof userId !== "string" || !userId) return fail(502, "musicServerRequestFailed");
  return { token, userId };
}

async function publicInfo(url: string): Promise<{ name: string; version: string }> {
  try {
    const response = await pinnedFetch(`${url}/System/Info/Public`, {
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    const body = asObject(await response.json().catch(() => null));
    return {
      name: typeof body?.ServerName === "string" && body.ServerName ? body.ServerName : "Jellyfin",
      version: typeof body?.Version === "string" ? body.Version : "",
    };
  } catch (e) {
    if (e instanceof HttpError) throw e;
    return { name: "Jellyfin", version: "" };
  }
}

export async function connect(
  userId: number,
  input: { url: string; username: string; password: string }
): Promise<void> {
  const server = parseServerUrl(input.url);
  if (!server.ok) return bad("invalidMusicServerUrl");
  const username = clean(input.username, 100);
  if (!username || !input.password) return bad("musicServerCredentialsRequired");
  await requireReachable(server.base);
  const deviceId = rid(8);
  const { token, userId: jellyfinUserId } = await login(server.base, username, input.password, deviceId);
  const info = await publicInfo(server.base);
  await repo.saveLink(userId, {
    url: server.base,
    username,
    password: seal(input.password),
    jellyfinUserId,
    deviceId,
    ...info,
    createdAt: now(),
  });
  forgetMatches("jellyfin", userId);
  rememberToken(userId, server.base, username, token);
}

export async function disconnect(userId: number): Promise<void> {
  await repo.removeLink(userId);
  forgetMatches("jellyfin", userId);
  forgetToken(userId);
}

async function loginLink(link: repo.Link): Promise<string> {
  const password = unseal(link.password);
  if (password === null) return fail(400, "musicServerAuthFailed");
  const { token } = await login(link.url, link.username, password, link.deviceId);
  rememberToken(link.userId, link.url, link.username, token);
  return token;
}

async function tokenFor(link: repo.Link, force = false): Promise<string> {
  if (!force) {
    const cached = tokens.get(link.userId);
    if (cached && cached.url === link.url && cached.username === link.username) return cached.token;
  }
  const running = loggingIn.get(link.userId);
  if (running) return running;
  const loading = loginLink(link).finally(() => {
    if (loggingIn.get(link.userId) === loading) loggingIn.delete(link.userId);
  });
  loggingIn.set(link.userId, loading);
  return loading;
}

async function request(link: repo.Link, path: string): Promise<Response> {
  const resolved = await requireReachable(link.url);
  const attempt = async (token: string) => {
    try {
      return await pinnedFetch(`${link.url}${path}`, {
        headers: { "X-Emby-Token": token },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
        resolved,
      });
    } catch (e) {
      if (e instanceof HttpError) throw e;
      return fail(502, "musicServerUnreachable");
    }
  };
  let response = await attempt(await tokenFor(link));
  if (response.status === 401) {
    forgetToken(link.userId);
    response = await attempt(await tokenFor(link, true));
  }
  return response;
}

export async function auth(link: repo.Link): Promise<JellyfinAuth> {
  await requireReachable(link.url);
  return {
    kind: "jellyfin",
    base: link.url,
    userId: link.jellyfinUserId,
    token: await tokenFor(link),
    deviceId: link.deviceId,
    name: link.name || "Jellyfin",
  };
}

async function search(link: repo.Link, artist: string, track: string): Promise<MusicMatch[]> {
  const hit = cachedMatches("jellyfin", link.userId, artist, track);
  if (hit) return hit;
  await limit(`music-search:${link.userId}`, SEARCHES_PER_HOUR, 3600);
  const query = new URLSearchParams({
    userId: link.jellyfinUserId,
    searchTerm: `${artist} ${track}`.slice(0, 500),
    includeItemTypes: "Audio",
    recursive: "true",
    limit: "20",
    fields: "AlbumId,Artists,RunTimeTicks",
  });
  const response = await request(link, `/Items?${query}`);
  if (!response.ok) return fail(502, "musicServerRequestFailed");
  const body = asObject(await response.json().catch(() => null));
  const matches = pickJellyfin(body?.Items, artist, track);
  rememberMatches("jellyfin", link.userId, artist, track, matches);
  return matches;
}

export async function source(link: repo.Link, artist: string, track: string): Promise<JellyfinSource> {
  const [match] = await search(link, artist, track);
  if (!match) return fail(404, "musicServerNoMatch");
  return {
    proxy: `/api/music/stream?${new URLSearchParams({ id: match.id })}`,
    albumUrl: jellyfinAlbumUrl(link.url, match.albumId),
  };
}

export async function streamById(link: repo.Link, id: string, range: string | null): Promise<Response> {
  const resolved = await requireReachable(link.url);
  const play = async (token: string) => {
    const query = new URLSearchParams({ static: "true", api_key: token });
    try {
      return await fetchStream(
        `${link.url}/Audio/${encodeURIComponent(id)}/stream?${query}`,
        range,
        pinnedFetch,
        resolved
      );
    } catch (e) {
      if (e instanceof HttpError) throw e;
      return fail(502, "musicServerUnreachable");
    }
  };
  let response = await play(await tokenFor(link));
  if (response.status === 401) {
    forgetToken(link.userId);
    response = await play(await tokenFor(link, true));
  }
  if (response.status === 404) return fail(404, "musicServerNoMatch");
  if (!response.ok && response.status !== 416) return fail(502, "musicServerRequestFailed");
  const headers = new Headers({
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "Content-Disposition": "inline",
  });
  for (const name of ["content-type", "content-length", "content-range", "etag", "last-modified"]) {
    const value = response.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(response.body, { status: response.status, headers });
}
