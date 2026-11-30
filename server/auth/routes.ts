import { bad, ipOf, limit, limitWindows, Router, throttle, tokenOf } from "../http";
import { requestLocale } from "../i18n";
import { need } from "../guards";
import { disconnect } from "../realtime";
import { clean, norm } from "../util";
import { findByLogin } from "./repo";
import { confirmEmail, requestReset, resetPassword, sendVerification } from "./email";
import {
  endSession,
  hashPassword,
  logIn,
  loginKey,
  me,
  MIN_PASSWORD,
  signUp,
  startSession,
  validEmail,
} from "./service";
import { checkTurnstile, turnstileSiteKey } from "./turnstile";
import { oauthProviders } from "./oauth/routes";
import { creditInvite } from "../invites/routes";
import { finishLogin } from "./totp";
import type { LoginResult } from "../../shared/totp";
import { safeNext } from "../../shared/auth";
import type { AuthConfig, MeResponse, Ok, Session } from "../../shared/auth";

export const router = new Router();

// Last.fm clients send people to /api/auth to approve a token.
const toConsent = (c: { url: URL }) => Response.redirect(`/connect${c.url.search}`, 302);
router.get("/api/auth", toConsent);
router.get("/api/auth/", toConsent);

router.get<MeResponse>("/api/me", async (c) => ({ user: c.user ? await me(c.user, c.actor) : null }));

router.get<AuthConfig>("/api/auth/config", () => ({ turnstile: turnstileSiteKey(), oauth: oauthProviders() }));

router.post<Session>("/api/auth/signup", async (c) => {
  const ip = ipOf(c.req);
  await limitWindows(
    { kind: "sliding", key: `signup:${ip}`, max: 5, seconds: 3600, message: "tooManySignups" },
    { kind: "fixed", key: `signup-d:${ip}`, max: 15, seconds: 86_400, message: "tooManySignupsToday" }
  );
  await checkTurnstile(c.body.turnstile, ipOf(c.req), "signup");
  const username = clean(c.body.username, 15);
  const email = clean(c.body.email, 200).toLowerCase();
  const u = await signUp(username, email, String(c.body.password || ""), requestLocale(c.req), ipOf(c.req));
  await creditInvite(c, u.id);
  await sendVerification(u, requestLocale(c.req));
  await startSession(c.headers, u.id, c.req);
  return { user: await me(u) };
});

router.post<LoginResult>("/api/auth/login", async (c) => {
  await limit(`login:${ipOf(c.req)}`, 10, 300);
  const ident = String(c.body.username || "");
  const account = await findByLogin(norm(ident));
  await limit(loginKey(ipOf(c.req), ident, account), 30, 3600);
  await checkTurnstile(c.body.turnstile, ipOf(c.req), "login");
  const u = await logIn(ident, String(c.body.password || ""), ipOf(c.req), account);
  return finishLogin(c, u, safeNext(c.body.next));
});

router.post<Ok>("/api/auth/forgot", async (c) => {
  const email = clean(c.body.email, 200).toLowerCase();
  if (!validEmail(email)) bad("enterValidEmailAddress");
  const ip = ipOf(c.req);
  await limitWindows(
    { kind: "sliding", key: `forgot-m:${ip}`, max: 3, seconds: 30, message: "waitBeforeAskingAgain" },
    { kind: "sliding", key: `forgot:${ip}`, max: 20, seconds: 3600, message: "tooManyResetRequestsFrom" }
  );
  await checkTurnstile(c.body.turnstile, ipOf(c.req), "forgot");
  // per-address limits fail silently, so nobody can flood an inbox or learn whether the address has an account
  const perAddress = Promise.all([
    limit(`forgot-to-m:${email}`, 1, 30),
    limit(`forgot-to:${email}`, 10, 3600),
    throttle(`forgot-to-d:${email}`, 30, 86_400),
  ]);
  await perAddress.then(
    () => requestReset(email),
    () => {}
  );
  return { ok: true };
});

router.post<LoginResult>("/api/auth/reset", async (c) => {
  await limit(`reset:${ipOf(c.req)}`, 10, 3600);
  const password = String(c.body.password || "");
  if (password.length < MIN_PASSWORD) bad("passwordsNeedLeast8Characters");
  const u = await resetPassword(c.body.token, await hashPassword(password));
  return finishLogin(c, u);
});

router.post<Ok & { approvalPending: boolean }>("/api/auth/verify", async (c) => {
  await limit(`verify:${ipOf(c.req)}`, 20, 3600);
  const { approvalPending } = await confirmEmail(c.body.token);
  return { ok: true, approvalPending };
});

router.post<Ok>("/api/me/verify", async (c) => {
  const u = need(c);
  if (u.emailVerifiedAt) bad("emailAlreadyConfirmed");
  await limitWindows(
    { kind: "sliding", key: `verify-send-m:${u.id}`, max: 1, seconds: 30, message: "verificationJustSent" },
    { kind: "sliding", key: `verify-send:${u.id}`, max: 10, seconds: 3600, message: "tooManyLinksSent" },
    { kind: "fixed", key: `verify-send-d:${u.id}`, max: 30, seconds: 86_400, message: "tooManyLinksSentToday" },
    {
      kind: "sliding",
      key: `verify-send-ip:${ipOf(c.req)}`,
      max: 30,
      seconds: 3600,
      message: "tooManyRequestsFromHere",
    }
  );
  await sendVerification(u, requestLocale(c.req));
  return { ok: true };
});

router.post<Ok>("/api/auth/logout", async (c) => {
  await endSession(c.headers, tokenOf(c.req));
  // other tabs reconnect if still signed in
  if (c.user) disconnect(c.user.id);
  return { ok: true };
});
