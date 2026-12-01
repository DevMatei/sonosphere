import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../../http";

const member = {
  id: 7,
  username: "member",
  email: "member@example.test",
  emailVerifiedAt: 1 as number | null,
  passwordHash: "hash",
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
} as Viewer;
const admin = { ...member, id: 1, username: "admin", isAdmin: true, role: "admin" } as Viewer;

type Profile = { subject: string; name: string; email: string | null; emailVerified: boolean };
type Pending = { provider: string; subject: string; name: string; email: string; next: string };
type State = { provider: string; intent: "login" | "link"; userId: number; next: string; verifier: string };

const state = {
  user: null as Viewer | null,
  actor: null as Viewer | null,
  profile: { subject: "s-1", name: "Alice", email: "alice@example.test", emailVerified: true } as Profile,
  stateValue: null as State | null,
  pendingValue: null as Pending | null,
  stateSaved: true,
  pendingSaved: true,
  takePending: true,
  attempt: true,
  linkedUser: null as { link: { name: string }; user: Viewer | null } | null,
  linksForCallback: [] as { provider: string; subject: string; userId: number; name: string }[],
  links: [] as { provider: string; subject: string; userId: number; name: string; createdAt: number }[],
  emailTaken: false,
  loginBanned: false,
  twoFactor: false,
  createError: null as Error | null,
  unlinkOutcome: "ok" as "ok" | "missing" | "last",
  calls: [] as string[],
  kv: [] as string[],
  sentry: [] as unknown[],
  changes: [] as unknown[],
  added: [] as unknown[],
  renamed: [] as unknown[],
  restored: [] as string[],
};

const providers = [
  {
    id: "google",
    label: "Google",
    clientId: "google-id",
    clientSecret: "google-secret",
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scope: "openid email",
    pkce: true,
    profile: async () => state.profile,
  },
  {
    id: "discord",
    label: "Discord",
    clientId: "discord-id",
    clientSecret: "discord-secret",
    authorizeUrl: "https://discord.com/oauth2/authorize",
    tokenUrl: "https://discord.com/api/oauth2/token",
    scope: "identify email",
    pkce: false,
    profile: async () => state.profile,
  },
  {
    id: "twitch",
    label: "Twitch",
    clientId: "twitch-id",
    clientSecret: "twitch-secret",
    authorizeUrl: "https://id.twitch.tv/oauth2/authorize",
    tokenUrl: "https://id.twitch.tv/oauth2/token",
    scope: "openid user:read:email",
    pkce: false,
    profile: async () => state.profile,
  },
];

mock.module("../session", () => ({
  SECURE: "",
  viewerOf: async () => ({ user: state.user, actor: state.actor }),
  impersonating: (user: Viewer | null, actor: Viewer | null) => !!user && !!actor && user.id !== actor.id,
  tokenOf: () => "",
  hexCookie: (req: Request, name: string) => {
    const value = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(req.headers.get("cookie") || "")?.[1] ?? "";
    return /^[a-f0-9]+$/.test(value) ? value : "";
  },
}));
mock.module("../../site/roles", () => ({
  isStaff: (u: Viewer | null) => !!u && !u.banned && (u.isAdmin || u.role === "moderator"),
  isAdmin: (u: Viewer | null) => !!u && !u.banned && u.isAdmin,
}));
mock.module("../../site/audit", () => ({ audit: async () => {} }));
mock.module("../../kv", () => ({
  attempt: async () => state.attempt,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
  trySetJson: async (key: string, value: unknown) => {
    state.kv.push(`set:${key}:${JSON.stringify(value)}`);
    return key.startsWith("oauth:state:") ? state.stateSaved : state.pendingSaved;
  },
  setJson: async (key: string) => {
    state.restored.push(key);
  },
  getJson: async (key: string) => {
    state.kv.push(`get:${key}`);
    return key.startsWith("oauth:state:") ? state.stateValue : state.pendingValue;
  },
  takeJson: async (key: string) => {
    state.kv.push(`take:${key}`);
    if (key.startsWith("oauth:state:")) return state.stateValue;
    return state.takePending ? state.pendingValue : null;
  },
}));
mock.module("../../mail", () => ({ SITE_URL: "https://sonosphere.test" }));
mock.module("@sentry/bun", () => ({
  startSpan: (_options: unknown, run: () => Promise<unknown>) => run(),
  captureException: (error: unknown) => state.sentry.push(error),
}));
mock.module("../ips", () => ({ loginBanned: async () => state.loginBanned }));
mock.module("../repo", () => ({ emailTaken: async () => state.emailTaken }));
mock.module("../service", () => ({
  checkNewAccount: async (username: string, email: string, ip: string) => {
    state.calls.push(`check:${username}:${email}:${ip}`);
  },
  createAccount: async (username: string, email: string, passwordHash: string, locale: string, verified: boolean) => {
    state.calls.push(`create:${username}:${email}:${passwordHash}:${locale}:${verified}`);
    if (state.createError) throw state.createError;
    return { ...member, username, email };
  },
  me: async (u: Viewer) => {
    state.calls.push(`me:${u.id}`);
    return { username: u.username };
  },
  startSession: async (headers: Headers, userId: number) => {
    state.calls.push(`start:${userId}`);
    headers.append("Set-Cookie", "sid=new");
  },
}));
mock.module("./providers", () => ({
  PROVIDERS: providers,
  providerById: (id: string) => providers.find((provider) => provider.id === id) ?? null,
  providerLabel: (id: string) => providers.find((provider) => provider.id === id)?.label ?? id,
}));
mock.module("../totp", () => ({
  startLogin: async (_c: unknown, u: Viewer, next: string) => {
    state.calls.push(`start-login:${u.id}:${next}`);
    return state.twoFactor;
  },
}));
mock.module("./repo", () => ({
  findLink: async (provider: string, subject: string) => {
    state.calls.push(`find-link:${provider}:${subject}`);
    return state.links.find((link) => link.provider === provider && link.subject === subject) ?? null;
  },
  addLink: async (link: unknown, userId: number) => {
    state.added.push({ link, userId });
  },
  findLinkedUser: async () => state.linkedUser,
  linksForCallback: async () => state.linksForCallback,
  linksOf: async () => state.links,
  renameLink: async (provider: string, subject: string, name: string) => {
    state.renamed.push({ provider, subject, name });
  },
  unlink: async () => state.unlinkOutcome,
}));
mock.module("../../account/history", () => ({
  recordChange: async (...args: unknown[]) => {
    state.changes.push(args);
  },
}));
mock.module("../../invites/routes", () => ({
  creditInvite: async (_c: unknown, userId: number) => {
    state.calls.push(`invite:${userId}`);
  },
}));
mock.module("../../discord/roles", () => ({
  syncMemberRole: async (subject: string, userId: number) => {
    state.calls.push(`sync-role:${subject}:${userId}`);
  },
}));

const originalFetch = globalThis.fetch;
let fetched: { url: string; init?: RequestInit }[] = [];
let tokenResponse: () => Promise<Response> = async () => Response.json({ access_token: "access-token" });
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  fetched.push({ url: String(input), init });
  return tokenResponse();
}) as typeof fetch;

const { router } = await import("./routes");
const { HttpError } = await import("../../http");

afterAll(() => {
  globalThis.fetch = originalFetch;
});

const request = (path: string, method = "GET", body?: unknown, cookie = "") =>
  router.handle(
    new Request(`https://sonosphere.test${path}`, {
      method,
      headers: {
        ...(body ? { "content-type": "application/json" } : {}),
        ...(cookie ? { cookie } : {}),
        "x-forwarded-for": "203.0.113.9",
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  );

beforeEach(() => {
  state.user = null;
  state.actor = null;
  state.profile = { subject: "s-1", name: "Alice", email: "alice@example.test", emailVerified: true };
  state.stateValue = null;
  state.pendingValue = null;
  state.stateSaved = true;
  state.pendingSaved = true;
  state.takePending = true;
  state.attempt = true;
  state.linkedUser = null;
  state.linksForCallback = [];
  state.links = [];
  state.emailTaken = false;
  state.loginBanned = false;
  state.twoFactor = false;
  state.createError = null;
  state.unlinkOutcome = "ok";
  state.calls = [];
  state.kv = [];
  state.sentry = [];
  state.changes = [];
  state.added = [];
  state.renamed = [];
  state.restored = [];
  fetched = [];
  tokenResponse = async () => Response.json({ access_token: "access-token" });
});

test("an unknown provider returns to login with an off code", async () => {
  const response = await request("/api/auth/oauth/github/start");
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("/login?oauth=off");
  expect(state.kv).toEqual([]);
});

test("starting a login stores the state and redirects with PKCE for Google", async () => {
  const response = await request("/api/auth/oauth/google/start?next=/library");
  expect(response.status).toBe(302);
  const location = new URL(response.headers.get("location")!);
  expect(location.origin + location.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
  expect(location.searchParams.get("client_id")).toBe("google-id");
  expect(location.searchParams.get("redirect_uri")).toBe("https://sonosphere.test/api/auth/oauth/google/callback");
  expect(location.searchParams.get("scope")).toBe("openid email");
  expect(location.searchParams.get("next")).toBeNull();
  expect(location.searchParams.get("code_challenge_method")).toBe("S256");
  expect(location.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const stateToken = location.searchParams.get("state")!;
  expect(stateToken).toMatch(/^[a-f0-9]{32}$/);
  expect(response.headers.getSetCookie()[0]).toStartWith(`oauth_state=${stateToken}; Path=/api/auth/oauth`);
  const saved = state.kv.find((entry) => entry.startsWith("set:oauth:state:"))!;
  expect(saved).toStartWith(`set:oauth:state:${new Bun.CryptoHasher("sha256").update(stateToken).digest("hex")}:`);
});

test("starting a Discord login has no PKCE verifier", async () => {
  const response = await request("/api/auth/oauth/discord/start");
  const location = new URL(response.headers.get("location")!);
  expect(location.searchParams.get("code_challenge")).toBeNull();
  expect(location.searchParams.get("state")).toMatch(/^[a-f0-9]{32}$/);
});

test("linking requires a signed-in, confirmed, non-impersonated account", async () => {
  let response = await request("/api/auth/oauth/google/start?intent=link");
  expect(response.headers.get("location")).toBe("/login?next=%2Fsettings%2Faccount");

  state.user = { ...member, emailVerifiedAt: null };
  state.actor = state.user;
  response = await request("/api/auth/oauth/google/start?intent=link");
  expect(response.headers.get("location")).toBe("/settings/account?oauth=confirm");

  state.user = member;
  state.actor = admin;
  response = await request("/api/auth/oauth/google/start?intent=link");
  expect(response.status).toBe(403);

  state.actor = member;
  response = await request("/api/auth/oauth/google/start?intent=link&next=/settings");
  expect(response.status).toBe(302);
  const saved = state.kv.find((entry) => entry.startsWith("set:oauth:state:"))!;
  expect(saved).toContain('"intent":"link"');
  expect(saved).toContain('"userId":7');
});

test("a state that cannot be stored is a temporary outage", async () => {
  state.stateSaved = false;
  const response = await request("/api/auth/oauth/google/start");
  expect(response.status).toBe(503);
});

test("starting is rate limited by address", async () => {
  state.attempt = false;
  const response = await request("/api/auth/oauth/google/start");
  expect(response.status).toBe(429);
  expect(state.kv).toEqual([]);
});

test("a callback without a matching state expires and clears the cookie", async () => {
  const response = await request("/api/auth/oauth/google/callback?state=abc123&code=code");
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("/login?oauth=expired");
  expect(response.headers.getSetCookie()[0]).toContain("oauth_state=; Path=/api/auth/oauth");

  state.stateValue = { provider: "discord", intent: "login", userId: 0, next: "/", verifier: "" };
  const mismatched = await request(
    "/api/auth/oauth/google/callback?state=abc123&code=code",
    "GET",
    undefined,
    "oauth_state=abc123"
  );
  expect(mismatched.headers.get("location")).toBe("/login?oauth=expired");
});

test("a callback can be cancelled or come from a disabled provider", async () => {
  state.stateValue = { provider: "google", intent: "login", userId: 0, next: "/", verifier: "" };
  let response = await request(
    "/api/auth/oauth/google/callback?state=abc123&error=access_denied",
    "GET",
    undefined,
    "oauth_state=abc123"
  );
  expect(response.headers.get("location")).toBe("/login?oauth=cancelled");

  state.stateValue = { provider: "github", intent: "login", userId: 0, next: "/", verifier: "" };
  response = await request(
    "/api/auth/oauth/github/callback?state=abc123&code=code",
    "GET",
    undefined,
    "oauth_state=abc123"
  );
  expect(response.headers.get("location")).toBe("/login?oauth=off");
});

test("an unverified provider email is refused", async () => {
  state.stateValue = { provider: "google", intent: "login", userId: 0, next: "/", verifier: "" };
  state.profile = { subject: "s-1", name: "Alice", email: "alice@example.test", emailVerified: false };
  const response = await request(
    "/api/auth/oauth/google/callback?state=abc123&code=code",
    "GET",
    undefined,
    "oauth_state=abc123"
  );
  expect(response.headers.get("location")).toBe("/login?oauth=unverified");
});

test("a failed token exchange is reported and returns a failed code", async () => {
  state.stateValue = { provider: "google", intent: "login", userId: 0, next: "/", verifier: "" };
  tokenResponse = async () => new Response("bad", { status: 500 });
  const response = await request(
    "/api/auth/oauth/google/callback?state=abc123&code=code",
    "GET",
    undefined,
    "oauth_state=abc123"
  );
  expect(response.headers.get("location")).toBe("/login?oauth=failed");
  expect(state.sentry).toHaveLength(1);
});

test("a linked account signs in, following its stored next path", async () => {
  state.stateValue = { provider: "google", intent: "login", userId: 0, next: "/library", verifier: "v" };
  state.linkedUser = { link: { name: "Alice" }, user: member };
  const response = await request(
    "/api/auth/oauth/google/callback?state=abc123&code=code",
    "GET",
    undefined,
    "oauth_state=abc123"
  );
  expect(response.headers.get("location")).toBe("/library");
  expect(state.calls).toEqual(["start-login:7:/library"]);
  expect(fetched[0]!.url).toBe("https://oauth2.googleapis.com/token");
  const form = fetched[0]!.init?.body as URLSearchParams;
  expect(form.get("code")).toBe("code");
  expect(form.get("code_verifier")).toBe("v");
});

test("a renamed provider account updates its link and history", async () => {
  state.stateValue = { provider: "google", intent: "login", userId: 0, next: "/", verifier: "" };
  state.profile = { ...state.profile, name: "Alice New" };
  state.linkedUser = { link: { name: "Alice Old" }, user: member };
  await request("/api/auth/oauth/google/callback?state=abc123&code=code", "GET", undefined, "oauth_state=abc123");
  expect(state.renamed).toEqual([{ provider: "google", subject: "s-1", name: "Alice New" }]);
  expect(state.changes).toEqual([[7, "google name", "Alice Old", "Alice New"]]);
});

test("a linked banned account is refused and 2FA is delegated to the login page", async () => {
  state.stateValue = { provider: "google", intent: "login", userId: 0, next: "/", verifier: "" };
  state.linkedUser = { link: { name: "Alice" }, user: { ...member, banned: true } };
  let response = await request(
    "/api/auth/oauth/google/callback?state=abc123&code=code",
    "GET",
    undefined,
    "oauth_state=abc123"
  );
  expect(response.headers.get("location")).toBe("/login?oauth=banned");

  state.linkedUser = { link: { name: "Alice" }, user: member };
  state.loginBanned = true;
  response = await request(
    "/api/auth/oauth/google/callback?state=abc123&code=code",
    "GET",
    undefined,
    "oauth_state=abc123"
  );
  expect(response.headers.get("location")).toBe("/login?oauth=banned");

  state.loginBanned = false;
  state.twoFactor = true;
  response = await request(
    "/api/auth/oauth/google/callback?state=abc123&code=code",
    "GET",
    undefined,
    "oauth_state=abc123"
  );
  expect(response.headers.get("location")).toBe("/login?twoFactor=1");
});

test("linking a provider stores the link and returns to settings", async () => {
  state.user = member;
  state.actor = member;
  state.stateValue = { provider: "discord", intent: "link", userId: 7, next: "/", verifier: "" };
  const response = await request(
    "/api/auth/oauth/discord/callback?state=abc123&code=code",
    "GET",
    undefined,
    "oauth_state=abc123"
  );
  expect(response.headers.get("location")).toBe("/settings/account?linked=discord");
  expect(state.added).toEqual([{ link: { provider: "discord", subject: "s-1", name: "Alice" }, userId: 7 }]);
  expect(state.calls).toEqual(["sync-role:s-1:7"]);
});

test("linking refuses a provider account owned by someone else or an existing provider", async () => {
  state.user = member;
  state.actor = member;
  state.stateValue = { provider: "google", intent: "link", userId: 7, next: "/", verifier: "" };
  state.linksForCallback = [{ provider: "google", subject: "s-1", userId: 9, name: "Alice" }];
  let response = await request(
    "/api/auth/oauth/google/callback?state=abc123&code=code",
    "GET",
    undefined,
    "oauth_state=abc123"
  );
  expect(response.headers.get("location")).toBe("/settings/account?oauth=taken");

  state.linksForCallback = [{ provider: "google", subject: "other", userId: 7, name: "Other" }];
  response = await request(
    "/api/auth/oauth/google/callback?state=abc123&code=code",
    "GET",
    undefined,
    "oauth_state=abc123"
  );
  expect(response.headers.get("location")).toBe("/settings/account?oauth=already");
});

test("a link intent cannot complete for a different session", async () => {
  state.user = { ...member, id: 8 };
  state.actor = state.user;
  state.stateValue = { provider: "google", intent: "link", userId: 7, next: "/", verifier: "" };
  const response = await request(
    "/api/auth/oauth/google/callback?state=abc123&code=code",
    "GET",
    undefined,
    "oauth_state=abc123"
  );
  expect(response.headers.get("location")).toBe("/settings/account?oauth=expired");
});

test("a new provider account saves a pending sign-up and asks for a username", async () => {
  state.stateValue = { provider: "google", intent: "login", userId: 0, next: "/library", verifier: "" };
  state.linkedUser = null;
  const response = await request(
    "/api/auth/oauth/google/callback?state=abc123&code=code",
    "GET",
    undefined,
    "oauth_state=abc123"
  );
  expect(response.headers.get("location")).toBe("/join/oauth");
  expect(response.headers.getSetCookie().some((cookie) => cookie.startsWith("oauth_ticket="))).toBe(true);
  const saved = state.kv.find((entry) => entry.startsWith("set:oauth:pending:"))!;
  expect(saved).toContain('"provider":"google"');
  expect(saved).toContain('"subject":"s-1"');
  expect(saved).toContain('"next":"/library"');
});

test("an address already used by an account cannot create a second one", async () => {
  state.stateValue = { provider: "google", intent: "login", userId: 0, next: "/", verifier: "" };
  state.emailTaken = true;
  const response = await request(
    "/api/auth/oauth/google/callback?state=abc123&code=code",
    "GET",
    undefined,
    "oauth_state=abc123"
  );
  expect(response.headers.get("location")).toBe("/login?oauth=email");
});

test("pending sign-up cannot be saved when the store fails", async () => {
  state.stateValue = { provider: "google", intent: "login", userId: 0, next: "/", verifier: "" };
  state.pendingSaved = false;
  const response = await request(
    "/api/auth/oauth/google/callback?state=abc123&code=code",
    "GET",
    undefined,
    "oauth_state=abc123"
  );
  expect(response.status).toBe(503);
});

test("the pending endpoint suggests a username and labels the provider", async () => {
  state.pendingValue = { provider: "google", subject: "s-1", name: "Alice@example.test", email: "a@b.test", next: "/" };
  let response = await request("/api/auth/oauth/pending", "GET", undefined, "oauth_ticket=abc123");
  expect(await response.json()).toEqual({ provider: "Google", username: "Alice", email: "a@b.test" });

  state.pendingValue = { ...state.pendingValue, name: "123" };
  response = await request("/api/auth/oauth/pending", "GET", undefined, "oauth_ticket=abc123");
  expect(await response.json()).toEqual({ provider: "Google", username: "", email: "a@b.test" });

  state.pendingValue = null;
  response = await request("/api/auth/oauth/pending");
  expect(response.status).toBe(400);
});

test("completing a pending sign-up creates the account and starts a session", async () => {
  state.pendingValue = {
    provider: "google",
    subject: "s-1",
    name: "Alice",
    email: "alice@example.test",
    next: "/library",
  };
  const response = await request("/api/auth/oauth/complete", "POST", { username: "  Alice  " }, "oauth_ticket=abc123");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ user: { username: "Alice" }, next: "/library" });
  expect(state.calls).toEqual([
    "check:Alice:alice@example.test:203.0.113.9",
    "find-link:google:s-1",
    "create:Alice:alice@example.test::en:true",
    "invite:7",
    "start:7",
    "me:7",
  ]);
  expect(response.headers.getSetCookie()).toContain(
    "oauth_ticket=; Path=/api/auth/oauth; HttpOnly; SameSite=Lax; Max-Age=0"
  );
});

test("completing an expired or already linked pending sign-up is refused", async () => {
  state.pendingValue = null;
  let response = await request("/api/auth/oauth/complete", "POST", { username: "Alice" }, "oauth_ticket=abc123");
  expect(response.status).toBe(400);

  state.pendingValue = { provider: "google", subject: "s-1", name: "Alice", email: "alice@example.test", next: "/" };
  state.links = [{ provider: "google", subject: "s-1", userId: 9, name: "Alice", createdAt: 1 }];
  response = await request("/api/auth/oauth/complete", "POST", { username: "Alice" }, "oauth_ticket=abc123");
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: expect.stringContaining("Google") });
});

test("a failed account creation restores the pending sign-up", async () => {
  state.pendingValue = { provider: "google", subject: "s-1", name: "Alice", email: "alice@example.test", next: "/" };
  state.createError = new HttpError(400, "usernameTaken");
  const response = await request("/api/auth/oauth/complete", "POST", { username: "Alice" }, "oauth_ticket=abc123");
  expect(response.status).toBe(400);
  expect(state.restored).toHaveLength(1);
  expect(state.kv).toContain("take:oauth:pending:" + new Bun.CryptoHasher("sha256").update("abc123").digest("hex"));
});

test("linked logins list configured and unknown providers", async () => {
  state.user = member;
  state.actor = member;
  state.links = [{ provider: "twitch", subject: "t", userId: 7, name: "AliceLive", createdAt: 123 }];
  const response = await request("/api/me/logins");
  expect(await response.json()).toEqual({
    hasPassword: true,
    providers: [
      { id: "google", label: "Google", connected: null },
      { id: "discord", label: "Discord", connected: null },
      { id: "twitch", label: "Twitch", connected: { name: "AliceLive", since: 123 } },
    ],
  });

  state.user = null;
  state.actor = null;
  expect((await request("/api/me/logins")).status).toBe(401);
});

test("unlinking reports missing and last-method refusals and succeeds otherwise", async () => {
  state.user = member;
  state.actor = member;
  state.unlinkOutcome = "missing";
  expect((await request("/api/me/logins/unlink", "POST", { provider: "google" })).status).toBe(400);
  state.unlinkOutcome = "last";
  expect((await request("/api/me/logins/unlink", "POST", { provider: "google" })).status).toBe(400);
  state.unlinkOutcome = "ok";
  const response = await request("/api/me/logins/unlink", "POST", { provider: "google" });
  expect(await response.json()).toEqual({ ok: true });
});
