import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";

let fail = (status: number, key: string, params?: Record<string, string | number>): never => {
  throw new Error(`fail not ready: ${status} ${key}`);
};

const member = {
  id: 7,
  username: "member",
  email: "member@example.test",
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
} as Viewer;
const admin = { ...member, id: 1, username: "admin", role: "admin", isAdmin: true } as Viewer;

const state = {
  user: member as Viewer | null,
  actor: member as Viewer | null,
  token: "",
  calls: [] as string[],
  signupUser: { ...member } as Viewer,
  loginUser: { ...member } as Viewer,
  resetUser: { ...member } as Viewer,
  loginResult: { user: { username: "member" } } as { user?: unknown; twoFactor?: boolean },
  approvalPending: false,
  attempt: true,
  rateResults: [] as number[],
  attemptKeys: [] as string[],
  rateKeys: [] as string[],
  turnstile: null as null | { status: number; key: string },
};

mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: state.user, actor: state.actor }),
  impersonating: (user: Viewer | null, actor: Viewer | null) => !!user && !!actor && user.id !== actor.id,
  tokenOf: () => state.token,
}));
mock.module("../site/roles", () => ({
  isStaff: (u: Viewer | null) => !!u && !u.banned && (u.isAdmin || u.role === "moderator"),
  isAdmin: (u: Viewer | null) => !!u && !u.banned && u.isAdmin,
}));
mock.module("../site/audit", () => ({ audit: async () => {} }));
mock.module("../kv", () => ({
  attempt: async (key: string) => {
    state.attemptKeys.push(key);
    return state.attempt;
  },
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async (windows: { key: string }[]) => {
    state.rateKeys.push(...windows.map((window) => window.key));
    return windows.map(() => state.rateResults.shift() ?? 0);
  },
}));
mock.module("./repo", () => ({
  findByLogin: async (ident: string) => {
    state.calls.push(`find:${ident}`);
    return state.loginUser;
  },
}));
mock.module("./email", () => ({
  confirmEmail: async (token: unknown) => {
    state.calls.push(`confirm:${String(token)}`);
    return { user: state.user, approvalPending: state.approvalPending };
  },
  requestReset: async (email: string) => {
    state.calls.push(`reset-mail:${email}`);
  },
  resetPassword: async (token: unknown, passwordHash: string) => {
    state.calls.push(`reset:${String(token)}:${passwordHash}`);
    return state.resetUser;
  },
  sendVerification: async (user: Viewer, locale: string) => {
    state.calls.push(`verify-mail:${user.id}:${locale}`);
  },
}));
mock.module("./service", () => ({
  endSession: async (headers: Headers, token = "") => {
    state.calls.push(`end:${token}`);
    headers.append("Set-Cookie", "sid=; Max-Age=0");
  },
  hashPassword: async (password: string) => {
    state.calls.push(`hash:${password}`);
    return "hashed-password";
  },
  logIn: async (ident: string, password: string, ip: string, account?: Viewer | null) => {
    state.calls.push(`login:${ident}:${password}:${ip}:${account?.id ?? "none"}`);
    return state.loginUser;
  },
  loginKey: (ip: string, ident: string, account: Viewer | null) =>
    `login-id:${account ? account.id : `as:${ident.toLowerCase()}`}:${ip}`,
  me: async (user: Viewer, actor?: Viewer | null) => {
    state.calls.push(`me:${user.id}:${actor?.id ?? "none"}`);
    return { username: user.username, impersonating: actor && actor.id !== user.id ? actor.username : null };
  },
  MIN_PASSWORD: 8,
  signUp: async (username: string, email: string, password: string, locale: string, ip: string) => {
    state.calls.push(`signup:${username}:${email}:${password}:${locale}:${ip}`);
    return state.signupUser;
  },
  startSession: async (headers: Headers, userId: number) => {
    state.calls.push(`start:${userId}`);
    headers.append("Set-Cookie", "sid=new");
  },
  validEmail: (email: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email),
}));
mock.module("./turnstile", () => ({
  checkTurnstile: async (token: unknown, ip: string, action: string) => {
    state.calls.push(`turnstile:${String(token)}:${ip}:${action}`);
    if (state.turnstile) fail(state.turnstile.status, state.turnstile.key);
  },
  turnstileSiteKey: () => "site-key",
}));
mock.module("./oauth/routes", () => ({
  oauthProviders: () => [{ id: "google", label: "Google" }],
}));
mock.module("../invites/routes", () => ({
  creditInvite: async (_c: unknown, userId: number) => {
    state.calls.push(`invite:${userId}`);
  },
}));
mock.module("./totp", () => ({
  finishLogin: async (_c: unknown, user: Viewer, next = "/") => {
    state.calls.push(`finish:${user.id}:${next}`);
    return state.loginResult;
  },
}));
mock.module("../realtime", () => ({
  disconnect: (userId: number) => state.calls.push(`disconnect:${userId}`),
}));

const { router } = await import("./routes");
const { HttpError } = await import("../http");
fail = (status: number, key: string, params?: Record<string, string | number>): never => {
  throw new HttpError(status, key as never, 0, params);
};

function request(path: string, method = "GET", body?: Record<string, unknown>, headers: Record<string, string> = {}) {
  return router.handle(
    new Request(`https://sonosphere.test${path}`, {
      method,
      headers: {
        ...(body ? { "content-type": "application/json" } : {}),
        "x-forwarded-for": "203.0.113.9",
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  );
}

beforeEach(() => {
  state.user = member;
  state.actor = member;
  state.token = "";
  state.calls = [];
  state.signupUser = { ...member };
  state.loginUser = { ...member };
  state.resetUser = { ...member };
  state.loginResult = { user: { username: "member" } };
  state.approvalPending = false;
  state.attempt = true;
  state.rateResults = [];
  state.attemptKeys = [];
  state.rateKeys = [];
  state.turnstile = null;
});

test("the API auth entry point redirects Last.fm clients to consent and keeps the query", async () => {
  for (const path of ["/api/auth?token=abc", "/api/auth/?token=abc"]) {
    const response = await request(path);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/connect?token=abc");
  }
});

test("me is empty for visitors and filled for signed-in users", async () => {
  state.user = null;
  state.actor = null;
  const anonymous = await request("/api/me");
  expect(await anonymous.json()).toEqual({ user: null });

  state.user = member;
  state.actor = admin;
  const signedIn = await request("/api/me");
  expect(await signedIn.json()).toEqual({ user: { username: "member", impersonating: "admin" } });
  expect(state.calls).toEqual(["me:7:1"]);
});

test("the auth config exposes Turnstile and configured OAuth providers", async () => {
  const response = await request("/api/auth/config");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ turnstile: "site-key", oauth: [{ id: "google", label: "Google" }] });
});

test("signing up cleans the fields, credits an invite, sends mail and starts a session", async () => {
  const response = await request("/api/auth/signup", "POST", {
    username: "  A very long username  ",
    email: "  ALICE@Example.TEST ",
    password: "long enough",
    turnstile: "captcha",
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ user: { username: "member", impersonating: null } });
  expect(state.calls).toEqual([
    "turnstile:captcha:203.0.113.9:signup",
    "signup:A very long use:alice@example.test:long enough:en:203.0.113.9",
    "invite:7",
    "verify-mail:7:en",
    "start:7",
    "me:7:none",
  ]);
  expect(state.rateKeys).toEqual(["signup:203.0.113.9", "signup-d:203.0.113.9"]);
});

test("a failed robot check stops a sign-up before anything is stored", async () => {
  state.turnstile = { status: 400, key: "completeCheckNotRobot" };
  const response = await request("/api/auth/signup", "POST", {
    username: "member",
    email: "member@example.test",
    password: "long enough",
  });
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: expect.stringContaining("robot") });
  expect(state.calls).toEqual(["turnstile:undefined:203.0.113.9:signup"]);
});

test("sign-up rate limits are enforced", async () => {
  state.rateResults = [-1, 0];
  const response = await request("/api/auth/signup", "POST", {
    username: "member",
    email: "member@example.test",
    password: "long enough",
  });
  expect(response.status).toBe(429);
  expect(state.calls).toEqual([]);
});

test("logging in normalizes the name, checks the account and finishes with a safe next path", async () => {
  state.loginResult = { twoFactor: true };
  const response = await request("/api/auth/login", "POST", {
    username: "  Member ",
    password: "secret",
    next: "//evil.example",
    turnstile: "captcha",
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ twoFactor: true });
  expect(state.calls).toEqual([
    "find:member",
    "turnstile:captcha:203.0.113.9:login",
    "login:  Member :secret:203.0.113.9:7",
    "finish:7:/",
  ]);
  expect(state.attemptKeys).toEqual(["login:203.0.113.9", "login-id:7:203.0.113.9"]);
});

test("a safe next path is kept", async () => {
  await request("/api/auth/login", "POST", { username: "member", password: "secret", next: "/library?x=1" });
  expect(state.calls).toContain("finish:7:/library?x=1");
});

test("forgot rejects an invalid address before sending anything", async () => {
  const response = await request("/api/auth/forgot", "POST", { email: "nope" });
  expect(response.status).toBe(400);
  expect(state.calls).toEqual([]);
});

test("forgot asks for a reset without revealing whether the address exists", async () => {
  const response = await request("/api/auth/forgot", "POST", { email: "  Alice@Example.TEST " });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
  expect(state.calls).toEqual(["turnstile:undefined:203.0.113.9:forgot", "reset-mail:alice@example.test"]);
  expect(state.rateKeys).toEqual(["forgot-m:203.0.113.9", "forgot:203.0.113.9"]);
  expect(state.attemptKeys).toEqual(["forgot-to-m:alice@example.test", "forgot-to:alice@example.test"]);
});

test("per-address forgot limits fail silently", async () => {
  state.attempt = false;
  const response = await request("/api/auth/forgot", "POST", { email: "alice@example.test" });
  expect(response.status).toBe(200);
  expect(state.calls).toEqual(["turnstile:undefined:203.0.113.9:forgot"]);
});

test("resetting a password enforces the minimum before hashing", async () => {
  const response = await request("/api/auth/reset", "POST", { token: "abc", password: "short" });
  expect(response.status).toBe(400);
  expect(state.calls).toEqual([]);
});

test("resetting a password hashes it, consumes the token and signs in", async () => {
  const response = await request("/api/auth/reset", "POST", { token: "abc", password: "long enough" });
  expect(response.status).toBe(200);
  expect(state.calls).toEqual(["hash:long enough", "reset:abc:hashed-password", "finish:7:/"]);
});

test("verifying an address reports whether approval is still pending", async () => {
  state.approvalPending = true;
  const response = await request("/api/auth/verify", "POST", { token: "abc" });
  expect(await response.json()).toEqual({ ok: true, approvalPending: true });
});

test("requesting another verification link needs a signed-in unverified account", async () => {
  state.user = null;
  state.actor = null;
  const anonymous = await request("/api/me/verify", "POST", {});
  expect(anonymous.status).toBe(401);

  state.user = { ...member, emailVerifiedAt: 1 } as Viewer;
  state.actor = state.user;
  const verified = await request("/api/me/verify", "POST", {});
  expect(verified.status).toBe(400);

  state.user = member;
  state.actor = member;
  const sent = await request("/api/me/verify", "POST", {});
  expect(await sent.json()).toEqual({ ok: true });
  expect(state.calls).toEqual(["verify-mail:7:en"]);
});

test("logout always clears the cookie and disconnects a signed-in user", async () => {
  state.token = "abc";
  const response = await request("/api/auth/logout", "POST", {});
  expect(await response.json()).toEqual({ ok: true });
  expect(state.calls).toEqual(["end:abc", "disconnect:7"]);

  state.calls = [];
  state.user = null;
  state.actor = null;
  await request("/api/auth/logout", "POST", {});
  expect(state.calls).toEqual(["end:abc"]);
});
