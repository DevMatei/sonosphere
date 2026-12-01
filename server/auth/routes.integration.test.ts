import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { MeResponse } from "../../shared/auth";
import type { ActiveSessions } from "../../shared/sessions";
import type { TotpRecovery, TotpSetup } from "../../shared/totp";
import type { Mail } from "../mail";
import { emailTokens, mailLog, scrobbles, users } from "../db/schema";
import { totpCode } from "./totp-code";

const databaseUrl = process.env.AUTH_TEST_DATABASE_URL;
const origin = "https://sonosphere.test";
const password = "fixture password";
let api: typeof import("../api").api;
let db: typeof import("../db/client").db;
let pg: typeof import("../db/client").pg;
let publicPlayingRoutes: typeof import("../listening/public").publicPlayingRoutes;
const mail: Mail[] = [];
const restore: (() => void)[] = [];
let client = 0;

function request(path: string, body?: Record<string, unknown>, cookie?: string, method = body ? "POST" : "GET") {
  return new Request(`${origin}${path}`, {
    method,
    headers: {
      "X-Forwarded-For": `192.0.2.${client}`,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

const call = (path: string, body?: Record<string, unknown>, cookie?: string) => api.handle(request(path, body, cookie));

function cookieOf(response: Response, name = "sid") {
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith(`${name}=`));
  expect(cookie).toBeDefined();
  return cookie!.split(";", 1)[0]!;
}

function expectNoSession(response: Response) {
  expect(response.headers.getSetCookie().some((cookie) => cookie.startsWith("sid="))).toBe(false);
}

function emailToken(username: string, path: "verify" | "reset") {
  const link = new RegExp(`${origin}/${path}\\?token=([a-f0-9]{64})`);
  const token = mail.findLast((message) => message.to === `${username}@example.test` && link.test(message.text));
  expect(token).toBeDefined();
  return token!.text.match(link)![1]!;
}

async function expectViewer(cookie: string, username: string | null) {
  const response = await call("/api/me", undefined, cookie);
  expect(response.status).toBe(200);
  const { user } = (await response.json()) as MeResponse;
  expect(user?.username ?? null).toBe(username);
  return user;
}

const login = (username: string, entered = password) => call("/api/auth/login", { username, password: entered });

async function signup(username: string) {
  const response = await call("/api/auth/signup", { username, email: `${username}@example.test`, password });
  expect(response.status).toBe(200);
  return cookieOf(response);
}

describe.skipIf(!databaseUrl)("authentication and privacy routes (disposable PostgreSQL)", () => {
  beforeAll(async () => {
    const target = new URL(databaseUrl!);
    if (target.hostname !== "127.0.0.1" || target.pathname !== "/sonosphere_auth_test") {
      throw new Error("AUTH_TEST_DATABASE_URL must point to the disposable local sonosphere_auth_test database");
    }
    Object.assign(process.env, {
      DATABASE_URL: databaseUrl!,
      SITE_URL: origin,
      NODE_ENV: "production",
      VALKEY_URL: "",
      ADMIN_USERS: "fixtureadmin",
      GOOGLE_CLIENT_ID: "fixture-client",
      GOOGLE_CLIENT_SECRET: "fixture-secret",
      TURNSTILE_SITE_KEY: "",
      TURNSTILE_SECRET_KEY: "",
      SMTP_URL: "",
      SMTP_HOST: "",
      SPOTIFY_TOKEN_KEY: "auth-test-key",
      MIGRATIONS: "",
      PREFLIGHT: "",
    });

    ({ db, pg } = await import("../db/client"));
    const [{ count }] = await pg<{ count: number }[]>`select count(*) from users`;
    if (count !== 0) throw new Error("Start with an empty sonosphere_auth_test database");

    const mailer = await import("../mail");
    const send = spyOn(mailer, "send").mockImplementation(async (message) => {
      mail.push(message);
    });
    const providerFetch = async (input: Parameters<typeof fetch>[0]) => {
      if (input === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "fixture-token" });
      if (input === "https://openidconnect.googleapis.com/v1/userinfo") {
        return Response.json({ sub: "fixture-google", email: "oauthuser@example.test", email_verified: true });
      }
      throw new Error(`Unexpected fetch in auth tests: ${input}`);
    };
    const fetchFixture = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(providerFetch, { preconnect: fetch.preconnect })
    );
    restore.push(
      () => send.mockRestore(),
      () => fetchFixture.mockRestore()
    );
    ({ api } = await import("../api"));
    ({ publicPlayingRoutes } = await import("../listening/public"));
  }, 30_000);

  afterAll(async () => {
    for (const reset of restore) reset();
    await pg?.end({ timeout: 5 });
  });

  beforeEach(() => {
    client++;
  });

  test("signup validates input, sets a secure session, and verifies the mailbox", async () => {
    const invalid = await call("/api/auth/signup", { username: "signupuser", email: "invalid", password });
    expect(invalid.status).toBe(400);
    expectNoSession(invalid);

    const result = await call("/api/auth/signup", {
      username: "signupuser",
      email: "SignupUser@example.test",
      password,
    });
    expect(result.status).toBe(200);
    const sid = cookieOf(result);
    expect(result.headers.getSetCookie()).toContain(`${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000; Secure`);
    expect(await expectViewer(sid, "signupuser")).toMatchObject({
      email: "signupuser@example.test",
      emailVerified: false,
    });

    const token = emailToken("signupuser", "verify");
    expect((await call("/api/auth/verify", { token })).status).toBe(200);
    expect(await expectViewer(sid, "signupuser")).toMatchObject({ emailVerified: true });
    expect((await call("/api/auth/verify", { token })).status).toBe(400);
  });

  test("password sign-in rejects wrong credentials and logout invalidates the session", async () => {
    const original = await signup("passworduser");
    const wrong = await login("passworduser", "wrong password");
    expect(wrong.status).toBe(401);
    expectNoSession(wrong);

    const result = await login("PasswordUser@example.test");
    expect(result.status).toBe(200);
    const sid = cookieOf(result);
    await expectViewer(sid, "passworduser");
    const logout = await call("/api/auth/logout", {}, sid);
    expect(logout.status).toBe(200);
    expect(cookieOf(logout)).toBe("sid=");
    await expectViewer(sid, null);
    await expectViewer(original, "passworduser");
  });

  test("profile PATCH validates the entire request before starting an email change", async () => {
    const sid = await signup("profileuser");
    const patch = (body: Record<string, unknown>) => api.handle(request("/api/me", body, sid, "PATCH"));
    const email = "new-profile@example.test";
    const original = (await expectViewer(sid, "profileuser"))!;
    const changeTokens = () => db.select().from(emailTokens).where(eq(emailTokens.email, email));
    const approvalMail = () => db.select().from(mailLog).where(eq(mailLog.to, original.email));

    expect((await patch({ email, hideRecent: "true" })).status).toBe(400);
    expect((await patch({ email, realname: "Unverified" })).status).toBe(403);
    expect(await changeTokens()).toHaveLength(0);
    expect(await approvalMail()).toHaveLength(0);

    const saved = await patch({ email, hideRecent: true });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ user: { id: original.id, pendingEmail: email, hideRecent: true } });
    expect(await changeTokens()).toMatchObject([{ kind: "change-approve", userId: original.id }]);
    expect(await approvalMail()).toHaveLength(1);

    const theme = await patch({ theme: "dark" });
    expect(theme.status).toBe(200);
    expect(await theme.json()).toEqual({ user: { id: original.id, theme: "dark" } });
    expect(await expectViewer(sid, "profileuser")).toMatchObject({
      email: original.email,
      pendingEmail: email,
      hideRecent: true,
      theme: "dark",
    });
  });

  test("Google OAuth completes a verified signup and signs the linked user in on their next visit", async () => {
    const path = "/api/auth/oauth/google";
    const start = () => call(`${path}/start?next=/settings/account`);
    const callback = async () => {
      const response = await start();
      expect(response.status).toBe(302);
      const location = new URL(response.headers.get("Location")!);
      expect(location.searchParams.get("code_challenge_method")).toBe("S256");
      const state = location.searchParams.get("state");
      return call(`${path}/callback?code=fixture-code&state=${state}`, undefined, cookieOf(response, "oauth_state"));
    };

    const expired = await call(`${path}/callback`);
    expect(expired.headers.get("Location")).toBe("/login?oauth=expired");
    expectNoSession(expired);
    const pending = await callback();
    expect(pending.headers.get("Location")).toBe("/join/oauth");
    expectNoSession(pending);
    const created = await call(
      "/api/auth/oauth/complete",
      { username: "oauthuser" },
      cookieOf(pending, "oauth_ticket")
    );
    expect(created.status).toBe(200);
    expect(await expectViewer(cookieOf(created), "oauthuser")).toMatchObject({
      emailVerified: true,
      hasPassword: false,
    });

    const signedIn = await callback();
    expect(signedIn.headers.get("Location")).toBe("/settings/account");
    await expectViewer(cookieOf(signedIn), "oauthuser");
  });

  test("password recovery accepts an issued link once and revokes old sessions", async () => {
    const sid = await signup("resetuser");
    const known = await call("/api/auth/forgot", { email: "resetuser@example.test" });
    const unknown = await call("/api/auth/forgot", { email: "missing@example.test" });
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(await known.json()).toEqual({ ok: true });
    expect(await unknown.json()).toEqual({ ok: true });

    const token = emailToken("resetuser", "reset");
    const newPassword = "new fixture password";
    const result = await call("/api/auth/reset", { token, password: newPassword });
    expect(result.status).toBe(200);
    await expectViewer(cookieOf(result), "resetuser");
    await expectViewer(sid, null);
    expect((await login("resetuser")).status).toBe(401);
    expect((await login("resetuser", newPassword)).status).toBe(200);

    const used = await call("/api/auth/reset", { token, password: newPassword });
    expect(used.status).toBe(410);
    expectNoSession(used);
  });

  test("TOTP requires a second factor and a recovery code works only once", async () => {
    const sid = await signup("totpuser");
    const setup = await call("/api/me/totp/setup", { password }, sid);
    expect(setup.status).toBe(200);
    const { secret, ticket } = (await setup.json()) as TotpSetup;
    const step = Math.floor(Date.now() / 30_000);
    const enabled = await call("/api/me/totp/enable", { ticket, code: totpCode(secret, step) }, sid);
    expect(enabled.status).toBe(200);
    const { codes } = (await enabled.json()) as TotpRecovery;
    expect(codes).toHaveLength(10);

    const challenge = async () => {
      const response = await login("totpuser");
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ twoFactor: true });
      expectNoSession(response);
      return cookieOf(response, "two_factor");
    };
    const pending = await challenge();
    const denied = await call("/api/auth/totp", { code: "invalid" }, pending);
    expect(denied.status).toBe(400);
    expectNoSession(denied);
    const signedIn = await call("/api/auth/totp", { code: totpCode(secret, step + 1) }, pending);
    expect(signedIn.status).toBe(200);
    await expectViewer(cookieOf(signedIn), "totpuser");

    const recovered = await call("/api/auth/totp", { code: codes[0] }, await challenge());
    expect(recovered.status).toBe(200);
    await expectViewer(cookieOf(recovered), "totpuser");
    const used = await call("/api/auth/totp", { code: codes[0] }, await challenge());
    expect(used.status).toBe(400);
    expectNoSession(used);
  });

  test("session revocation belongs to the account owner and preserves their current session", async () => {
    const sid = await signup("sessionuser");
    const other = cookieOf(await login("sessionuser"));
    const unrelated = await signup("unrelated");
    const result = await call("/api/me/sessions", undefined, sid);
    expect(result.status).toBe(200);
    const { items } = (await result.json()) as ActiveSessions;
    expect(items).toHaveLength(2);
    const current = items.find((item) => item.current)!;
    const old = items.find((item) => !item.current)!;
    expect((await call("/api/me/sessions/revoke", { id: old.id })).status).toBe(401);
    expect((await call("/api/me/sessions/revoke", { id: old.id }, unrelated)).status).toBe(404);
    expect((await call("/api/me/sessions/revoke", { id: current.id }, sid)).status).toBe(404);

    expect((await call("/api/me/sessions/revoke", { id: old.id }, sid)).status).toBe(200);
    await expectViewer(other, null);
    await expectViewer(sid, "sessionuser");
    await expectViewer(unrelated, "unrelated");
  });

  test("impersonation changes the effective viewer and denies owner-only access", async () => {
    const subject = await signup("subjectuser");
    const admin = await signup("fixtureadmin");
    const path = "/api/admin/users/subjectuser/impersonate";
    expect((await call(path, {}, subject)).status).toBe(403);
    const result = await call(path, {}, admin);
    expect(result.status).toBe(200);
    const acting = `${admin}; ${cookieOf(result, "act_as")}`;
    expect(await expectViewer(acting, "subjectuser")).toMatchObject({ impersonating: { by: "fixtureadmin" } });

    expect((await call("/api/me/sessions", undefined, subject)).status).toBe(200);
    expect((await call("/api/me/sessions", undefined, acting)).status).toBe(403);
    expect((await call("/api/me/totp/setup", { password }, acting)).status).toBe(403);
    expect((await call("/api/admin/users", undefined, acting)).status).toBe(403);

    const stopped = await call("/api/me/stop-impersonating", {}, acting);
    expect(stopped.status).toBe(200);
    expect(cookieOf(stopped, "act_as")).toBe("act_as=");
    await expectViewer(admin, "fixtureadmin");
  });

  test("recent RSS links resolve the exact play after it leaves the first page", async () => {
    const sid = await signup("feedlistener");
    const recent = "/api/user/recent?name=feedlistener";
    const feed = "/api/feeds/feedlistener/recent";
    const played = await call("/api/scrobble", { artist: "Feed Artist", track: "Earlier play" }, sid);
    expect(played.status).toBe(200);
    const { items } = (await (await call(recent)).json()) as { items: { id: number }[] };
    const id = items[0]!.id;
    const url = `${origin}/user/feedlistener/library#scrobble-${id}`;
    const rss = await (await call(feed)).text();
    expect(rss).toContain(`<link>${url}</link>`);
    expect(rss).toContain(`<guid isPermaLink="false">sonosphere:scrobble:${id}</guid>`);

    const [play] = await db.select().from(scrobbles).where(eq(scrobbles.id, id));
    const { userId, trackId, artistId, playedAt } = play!;
    await db
      .insert(scrobbles)
      .values(Array.from({ length: 50 }, (_, i) => ({ userId, trackId, artistId, playedAt: playedAt + i + 1 })));
    const { listeningChanged } = await import("../realtime");
    listeningChanged(userId, "scrobbles");
    const latest = (await (await call(recent)).json()) as { items: { id: number }[]; total: number };
    expect(latest.total).toBe(51);
    expect(latest.items.map((item) => item.id)).not.toContain(id);
    const linked = `${recent}&scrobble=${id}`;
    expect(await (await call(linked)).json()).toMatchObject({ items: [{ id, title: "Earlier play" }], total: 1 });

    await signup("otherlistener");
    expect(await (await call(`/api/user/recent?name=otherlistener&scrobble=${id}`)).json()).toMatchObject({
      items: [],
      total: 0,
    });
    await db.update(users).set({ hideRecent: true }).where(eq(users.username, "feedlistener"));
    expect(await (await call(linked)).json()).toMatchObject({ items: [], hidden: true });
    expect((await call(feed)).status).toBe(403);
  });

  test("hide-recent keeps charts public; private listening restricts both to the owner", async () => {
    const sid = await signup("privateuser");
    const other = await signup("otheruser");
    const scrobble = await call("/api/scrobble", { artist: "Fixture Artist", track: "Fixture Track" }, sid);
    expect(scrobble.status).toBe(200);
    expect(await scrobble.json()).toMatchObject({ accepted: 1 });
    const filter = eq(users.username, "privateuser");
    const recent = "/api/user/recent?name=privateuser";
    const top = "/api/user/top?name=privateuser&kind=tracks";
    const profile = "/api/user?name=privateuser";
    const profileDetails = "/api/user/details?name=privateuser&overview=1";
    const nowPlaying = publicPlayingRoutes["/api/user/nowplaying"]!;
    const playing = "/api/user/nowplaying?name=privateuser";
    const expectVisibility = async (path: string, hidden: boolean, cookie?: string) => {
      const response = await call(path, undefined, cookie);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { hidden?: boolean };
      expect(Boolean(body.hidden)).toBe(hidden);
      expect(body).toMatchObject(hidden ? { items: [], total: 0 } : { items: [{ title: "Fixture Track" }], total: 1 });
    };

    await expectVisibility(recent, false);
    const core = await call(`${profile}&core=1`);
    expect(core.status).toBe(200);
    const coreBody = await core.json();
    expect(coreBody).toMatchObject({ playcount: 1, artistCount: 1, trackCount: 1 });
    expect(coreBody).not.toHaveProperty("streak");
    const full = await call(profile);
    expect(full.status).toBe(200);
    expect(await full.json()).toMatchObject({ playcount: 1, streak: 1, taste: null, obsession: null });
    expect((await nowPlaying(request(playing)))?.status).toBe(200);
    await db.update(users).set({ hideRecent: true }).where(filter);
    await expectVisibility(recent, true, other);
    await expectVisibility(top, false, other);

    await db.update(users).set({ privateListening: true }).where(filter);
    await expectVisibility(recent, true);
    await expectVisibility(top, true, other);
    await expectVisibility(recent, false, sid);
    await expectVisibility(top, false, sid);
    const privateDetails = await call(profileDetails, undefined, other);
    expect(privateDetails.status).toBe(200);
    expect(await privateDetails.json()).toMatchObject({ streak: 0, taste: null });
    const ownerDetails = await call(profileDetails, undefined, sid);
    expect(ownerDetails.status).toBe(200);
    expect(await ownerDetails.json()).toMatchObject({ streak: 1, taste: null });
    expect((await nowPlaying(request(playing, undefined, sid)))?.status).toBe(403);

    await db.update(users).set({ banned: true }).where(filter);
    expect((await call(recent, undefined, other)).status).toBe(404);
    expect((await call(profileDetails, undefined, other)).status).toBe(404);
  });
});
