import { createHash } from "node:crypto";
import { asObject, clean, digest, now, rid } from "../util";
import { bad, fail, HttpError, limit } from "../http";
import { seal, unseal } from "../seal";
import * as repo from "./repo";
import { parseServerUrl } from "../music/url";
import { PinnedAddressError, pinnedFetch } from "../music/pinned";
import { cachedMatches, forgetMatches, rememberMatches } from "../music/matches";
import { albumWebUrl, pickSongs } from "../../shared/subsonic";
import type { MusicMatch } from "../../shared/music-match";
import type { SubsonicAuth, SubsonicConnectBody, SubsonicSource } from "../../shared/subsonic";

const VERSION = "1.16.1";
const CLIENT = "Sonosphere";
const SEARCHES_PER_HOUR = 240;
const TOKEN_MODES_MAX = 500;
const TOKEN_MODE_TTL = 10 * 60_000;

type TokenMode = { token: boolean; until: number };
const tokenModes = new Map<string, TokenMode>();

const tokenModeKey = (link: repo.Link) => `${link.userId}:${link.url}:${link.username}:${digest(link.password)}`;

function rememberedToken(key: string): boolean | null {
  const mode = tokenModes.get(key);
  if (!mode) return null;
  if (mode.until <= Date.now()) {
    tokenModes.delete(key);
    return null;
  }
  return mode.token;
}

function rememberToken(key: string, token: boolean): void {
  if (!tokenModes.has(key) && tokenModes.size >= TOKEN_MODES_MAX) {
    const oldest = tokenModes.keys().next().value;
    if (oldest !== undefined) tokenModes.delete(oldest);
  }
  tokenModes.set(key, { token, until: Date.now() + TOKEN_MODE_TTL });
}

type Credentials = { url: string; username: string; password: string };
type Attempt = { kind: "ok"; body: Record<string, unknown> } | { kind: "auth" } | { kind: "missing" };

function checkRequestError(error: unknown): void {
  if (error instanceof HttpError) throw error;
  if (error instanceof PinnedAddressError) {
    if (error.state === "private") fail(400, "musicServerPrivateAddress");
    fail(502, "musicServerUnreachable");
  }
}

function credentialsOf(link: repo.Link): Credentials {
  const password = unseal(link.password);
  if (password === null) return fail(400, "musicServerAuthFailed");
  return { url: link.url, username: link.username, password };
}

function authQuery(credentials: Credentials, token: boolean): URLSearchParams {
  const query = new URLSearchParams({
    u: credentials.username,
    v: VERSION,
    c: CLIENT,
    f: "json",
  });
  if (token) {
    const salt = rid(6);
    query.set(
      "t",
      createHash("md5")
        .update(credentials.password + salt)
        .digest("hex")
    );
    query.set("s", salt);
  } else {
    query.set("p", `enc:${Buffer.from(credentials.password, "utf8").toString("hex")}`);
  }
  return query;
}

async function attemptJson(
  credentials: Credentials,
  method: string,
  extra: Record<string, string>,
  token: boolean
): Promise<Attempt> {
  const query = authQuery(credentials, token);
  for (const [key, value] of Object.entries(extra)) query.set(key, value);
  let response: Response;
  try {
    response = await pinnedFetch(`${credentials.url}/rest/${method}.view?${query}`, {
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    checkRequestError(e);
    return fail(502, "musicServerUnreachable");
  }
  const reply = asObject(asObject(await response.json().catch(() => null))?.["subsonic-response"]);
  if (!reply) {
    if (response.status === 401) return { kind: "auth" };
    return fail(502, "musicServerRequestFailed");
  }
  if (reply.status === "ok") return { kind: "ok", body: reply };
  const code = Number(asObject(reply.error)?.code) || 0;
  if (code === 40 || code === 41 || code === 42) return { kind: "auth" };
  if (code === 70) return { kind: "missing" };
  return fail(502, "musicServerRequestFailed");
}

async function jsonCall(
  credentials: Credentials,
  method: string,
  extra: Record<string, string> = {},
  preferredToken = true
): Promise<{ body: Record<string, unknown>; token: boolean }> {
  let token = preferredToken;
  let result = await attemptJson(credentials, method, extra, token);
  if (result.kind === "auth") {
    token = !token;
    result = await attemptJson(credentials, method, extra, token);
  }
  if (result.kind === "auth") return fail(400, "musicServerAuthFailed");
  return { body: result.kind === "ok" ? result.body : {}, token };
}

export async function verify(
  url: string,
  username: string,
  password: string
): Promise<{ name: string; version: string; openSubsonic: boolean; token: boolean }> {
  const { body, token } = await jsonCall({ url, username, password }, "ping");
  return {
    name: typeof body.type === "string" ? body.type : "",
    version:
      typeof body.serverVersion === "string"
        ? body.serverVersion
        : typeof body.version === "string"
          ? body.version
          : "",
    openSubsonic: body.openSubsonic === true,
    token,
  };
}

export async function connect(userId: number, input: SubsonicConnectBody): Promise<void> {
  const server = parseServerUrl(input.url);
  if (!server.ok) return bad("invalidMusicServerUrl");
  const username = clean(input.username, 100);
  if (!username || !input.password) return bad("musicServerCredentialsRequired");
  const { token: tokenAuth, ...info } = await verify(server.base, username, input.password);
  await repo.saveLink(userId, {
    url: server.base,
    username,
    password: seal(input.password),
    ...info,
    tokenAuth,
    createdAt: now(),
  });
  forgetMatches("subsonic", userId);
}

export async function disconnect(userId: number): Promise<void> {
  await repo.removeLink(userId);
  forgetMatches("subsonic", userId);
}

export async function auth(link: repo.Link): Promise<SubsonicAuth> {
  const query = authQuery(credentialsOf(link), true);
  return {
    kind: "subsonic",
    base: link.url,
    username: link.username,
    name: link.name,
    token: query.get("t") ?? "",
    salt: query.get("s") ?? "",
    direct: link.tokenAuth,
  };
}

async function search(link: repo.Link, artist: string, track: string): Promise<MusicMatch[]> {
  const hit = cachedMatches("subsonic", link.userId, artist, track);
  if (hit) return hit;
  await limit(`music-search:${link.userId}`, SEARCHES_PER_HOUR, 3600);
  const options = {
    query: `${artist} ${track}`.slice(0, 500),
    artistCount: "0",
    albumCount: "0",
    songCount: "20",
  };
  const { body, token } = await jsonCall(credentialsOf(link), "search3", options, link.tokenAuth);
  if (token !== link.tokenAuth) await repo.setTokenAuth(link, token);
  const songs = pickSongs(asObject(body.searchResult3)?.song, artist, track);
  rememberMatches("subsonic", link.userId, artist, track, songs);
  return songs;
}

export async function source(link: repo.Link, artist: string, track: string): Promise<SubsonicSource> {
  const [song] = await search(link, artist, track);
  if (!song) return fail(404, "musicServerNoMatch");
  return {
    proxy: `/api/music/stream?${new URLSearchParams({ id: song.id })}`,
    albumUrl: albumWebUrl(link.url, link.name, song.albumId),
  };
}

async function streamRequest(
  credentials: Credentials,
  id: string,
  token: boolean,
  range: string | null,
  timeoutMs: number
): Promise<{ kind: "audio"; response: Response } | { kind: "auth" | "missing" | "failed" }> {
  const query = authQuery(credentials, token);
  query.set("id", id);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await pinnedFetch(`${credentials.url}/rest/stream.view?${query}`, {
      headers: range ? { Range: range } : {},
      redirect: "error",
      signal: controller.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    checkRequestError(e);
    return { kind: "failed" };
  }
  clearTimeout(timer);
  if (response.status === 401) return { kind: "auth" };
  if (response.status === 404) return { kind: "missing" };
  const type = response.headers.get("content-type") || "";
  const error = type.includes("json") || type.includes("xml") || type.startsWith("text/");
  if (error) {
    const code = await errorCode(response);
    if (code === 40 || code === 41 || code === 42) return { kind: "auth" };
    if (code === 70) return { kind: "missing" };
    return { kind: "failed" };
  }
  if (!response.ok && response.status !== 416) return { kind: "failed" };
  return { kind: "audio", response };
}

async function errorCode(response: Response): Promise<number> {
  const type = response.headers.get("content-type") || "";
  if (type.includes("json")) {
    const body = await response.json().catch(() => null);
    return Number(asObject(asObject(asObject(body)?.["subsonic-response"])?.error)?.code) || 0;
  }
  const text = await response.text().catch(() => "");
  return Number(/<error[^>]*\bcode="(\d+)"/.exec(text)?.[1]) || 0;
}

function streamResponse(upstream: Response): Response {
  const headers = new Headers({
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "Content-Disposition": "inline",
  });
  for (const name of ["content-type", "content-length", "content-range", "etag", "last-modified"]) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}

export async function streamById(link: repo.Link, id: string, range: string | null): Promise<Response> {
  const credentials = credentialsOf(link);
  const modeKey = tokenModeKey(link);
  const deadline = Date.now() + 20_000;
  let token = rememberedToken(modeKey) ?? link.tokenAuth;
  let result = await streamRequest(credentials, id, token, range, 15_000);
  if (result.kind === "auth") {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return fail(404, "musicServerNoMatch");
    token = !token;
    result = await streamRequest(credentials, id, token, range, Math.min(15_000, remaining));
  }
  if (result.kind === "auth") return fail(400, "musicServerAuthFailed");
  if (result.kind === "missing") return fail(404, "musicServerNoMatch");
  if (result.kind !== "audio") return fail(502, "musicServerRequestFailed");

  rememberToken(modeKey, token);
  if (token !== link.tokenAuth && result.response.ok) {
    void repo.setTokenAuth(link, token).catch(() => {});
  }
  return streamResponse(result.response);
}
