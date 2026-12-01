import { checkTurnstile } from "../auth/turnstile";
import { confirmed, owner } from "../guards";
import { bad, ipOf, missing, Router, throttle } from "../http";
import { clean, now, rid } from "../util";
import * as repo from "./repo";
import { createSession } from "../compat/repo";
import type { AppAuthorized, AppInfo, AppOk, Apps, ListenToken } from "../../shared/apps";
import { SESSION_LABEL_MAX } from "../../shared/apps";

export const router = new Router();

const TOKEN_LIFE = 3600;

function sessionLabel(value: unknown): string {
  if (typeof value !== "string" || value.trim().length > SESSION_LABEL_MAX) bad("invalidSessionLabel");
  return clean(value, SESSION_LABEL_MAX);
}

// Native apps may use their own scheme (myapp://...); script-running and local-file schemes are refused.
function callbackUrl(raw: unknown): string {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  if (s.length > 500) bad("callbackUrlTooLong");
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return bad("callbackUrlIsntValidUrl");
  }
  if (["javascript:", "data:", "vbscript:", "file:", "blob:", "about:", "intent:"].includes(u.protocol))
    bad("kindCallbackUrlIsntAllowed");
  if (u.protocol !== "http:" && u.protocol !== "https:" && (!u.host || u.username || u.password))
    bad("callbackUrlIsntValidUrl");
  return u.href;
}

function callbackMatches(callback: string, registered: string): boolean {
  let got: URL;
  let want: URL;
  try {
    got = new URL(callback);
    want = new URL(registered);
  } catch {
    return false;
  }
  if (got.protocol !== want.protocol) return false;
  if (got.protocol === "http:" || got.protocol === "https:") return got.origin === want.origin;
  if (!got.host || !want.host || got.username || got.password || want.username || want.password) return false;
  return got.host === want.host && got.pathname === want.pathname;
}

router.get<Apps>("/api/apps", async (c) => {
  const u = owner(c);
  return { items: await repo.appsOf(u.id), sessions: await repo.sessionsOf(u.id) };
});

router.post<AppOk>("/api/apps", async (c) => {
  const u = confirmed(owner(c));
  const name = clean(c.body.name, 60) || bad("giveApplicationName");
  const cb = callbackUrl(c.body.callbackUrl);
  await throttle(`app-create:${u.id}`, 5, 86_400, "tooManyAppsToday");
  await checkTurnstile(c.body.turnstile, ipOf(c.req), "apiapp");
  await repo.createApp({
    userId: u.id,
    name,
    description: clean(c.body.description, 300),
    apiKey: rid(16),
    secret: rid(16),
    callbackUrl: cb,
  });
  return { ok: true };
});

router.patch<AppOk>("/api/apps/:id", async (c) => {
  await repo.setCallback(Number(c.params[0]), owner(c).id, callbackUrl(c.body.callbackUrl));
  return { ok: true };
});

router.delete<AppOk>("/api/apps/:id", async (c) => {
  const id = Number(c.params[0]);
  await repo.deleteApp(id, owner(c).id);
  return { ok: true };
});

router.post<AppOk>("/api/apps/revoke", async (c) => {
  const key = String(c.body.key);
  await repo.revokeSession(key, owner(c).id);
  return { ok: true };
});

router.patch<{ label: string }>("/api/apps/sessions/label", async (c) => {
  const u = owner(c);
  const { key, label } = c.body;
  if (typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key)) return missing("tokenNotFound");
  const value = sessionLabel(label);
  if (!(await repo.labelSession(key, u.id, value))) missing("tokenNotFound");
  return { label: value };
});

router.get<AppInfo>(
  "/api/apps/lookup",
  async (c) => (await repo.appByKey(c.q.get("api_key") ?? "")) ?? missing("applicationNotFound")
);

// Desktop sign-in brings the token from auth.getToken; web sign-in brings none, so one is made here, already approved.
router.post<AppAuthorized>("/api/apps/authorize", async (c) => {
  const u = owner(c);
  const apiKey = String(c.body.api_key ?? "");
  const app = (await repo.appByKey(apiKey)) ?? missing("applicationNotFound");
  const cb = callbackUrl(c.body.cb);
  const registered = callbackUrl(app.callbackUrl);
  // so a crafted link can't send the token to a site the app didn't register
  if (cb && registered && !callbackMatches(cb, registered)) bad("unregisteredRedirect");
  const back = cb || registered;
  let token = typeof c.body.token === "string" ? c.body.token : "";
  if (token) {
    if (!(await repo.approveToken(token, apiKey, u.id, now() - TOKEN_LIFE))) missing("tokenNotFound");
    if (!back && c.body.discordPresence === true) {
      const { connectFromApp } = await import("../presence/service");
      return { token, redirect: await connectFromApp(u.id, token) };
    }
  } else {
    if (!back) bad("applicationDidntSayWhereSend");
    token = rid(16);
    await repo.createApprovedToken(token, (await repo.appIdByKey(apiKey))!, u.id);
  }
  if (!back) return { token, redirect: null };
  const redirect = new URL(back);
  redirect.searchParams.set("token", token);
  return { token, redirect: redirect.href };
});

// for ListenBrainz-compatible players (served at /1/); shown once, and listed with the connected applications
router.post<ListenToken>("/api/apps/listen-token", async (c) => {
  const u = confirmed(owner(c));
  const label = sessionLabel(c.body.label === undefined ? "" : c.body.label);
  await throttle(`listen-token:${u.id}`, 10, 86_400, "tooManyTokensToday");
  await checkTurnstile(c.body.turnstile, ipOf(c.req), "listentoken");
  const token = crypto.randomUUID();
  await createSession(token, (await repo.appIdByKey("listenbrainz"))!, u.id, label);
  return { token };
});

// a link to set as a player's Last.fm server, passing calls on to Last.fm and copying scrobbles here
router.post<ListenToken>("/api/apps/relay-token", async (c) => {
  const u = confirmed(owner(c));
  const label = sessionLabel(c.body.label === undefined ? "" : c.body.label);
  await throttle(`listen-token:${u.id}`, 10, 86_400, "tooManyTokensToday");
  await checkTurnstile(c.body.turnstile, ipOf(c.req), "listentoken");
  const token = crypto.randomUUID();
  await createSession(token, (await repo.appIdByKey("relay"))!, u.id, label);
  return { token };
});
