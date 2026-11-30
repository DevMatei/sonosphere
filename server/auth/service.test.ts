import { beforeEach, expect, mock, test } from "bun:test";

class TestHttpError extends Error {
  constructor(
    public status: number,
    public key: string,
    public params?: Record<string, unknown>
  ) {
    super(key);
  }
}
const fail = (status: number, key: string, params?: Record<string, unknown>): never => {
  throw new TestHttpError(status, key, params);
};
const bad = (key: string, params?: Record<string, unknown>): never => fail(400, key, params);

const base = {
  id: 7,
  username: "member",
  email: "member@example.test",
  realname: "Member",
  pronouns: "they",
  about: "Hello",
  country: "US",
  profileLinks: "[]",
  imageId: null as string | null,
  bannerId: null as string | null,
  hideRecent: false,
  privateListening: false,
  shoutsEnabled: true,
  notifyPopups: true,
  registeredAt: 100,
  isAdmin: false,
  role: "user",
  suspended: false,
  banned: false,
  dmPolicy: "requests",
  emailNotify: "instant",
  emailMuted: "news,shouts",
  theme: "system",
  locale: "en",
  playbackOrder: "youtube",
  useProfileTheme: false,
  emailVerifiedAt: 1 as number | null,
  passwordHash: "hash",
  usernameNorm: "member",
  usernameChangeAfter: 0,
  profileAccent: null as string | null,
  profileAccentEnd: null as string | null,
  usernameFont: "default",
};

const state = {
  appearance: { usernameFont: "serif", profileAccent: "#112233", profileAccentEnd: null, showCosmetics: true },
  openReports: 4,
  unread: 3,
  dm: { unread: 2, requests: 1 },
  pending: "next@example.test" as string | null,
  userFound: base as typeof base | null,
  createdUserId: 42 as number | null,
  settingOpen: true,
  admins: new Set<string>(),
  synced: 0,
  passwordOk: true,
  loginBanned: false,
  signupBanned: false,
  badgeCalls: 0,
  calls: [] as string[],
};

const repo = {
  createSession: async (token: string, userId: number, req?: Request) => {
    state.calls.push(`session:${token}:${userId}:${req ? "req" : "no-req"}`);
  },
  deleteSession: async (token: string) => {
    state.calls.push(`delete-session:${token}`);
  },
  findByLogin: async (ident: string) => {
    state.calls.push(`find:${ident}`);
    return state.userFound;
  },
  emailTaken: async (email: string) => {
    state.calls.push(`email:${email}`);
    return email === "taken@example.test";
  },
  createUser: async () => {
    state.calls.push("create-user");
    return state.createdUserId!;
  },
  openReportCount: async () => {
    state.badgeCalls++;
    return state.openReports;
  },
  unreadCount: async () => {
    state.badgeCalls++;
    return state.unread;
  },
};

mock.module("../dm/service", () => ({
  dmCounts: async () => {
    state.badgeCalls++;
    return state.dm;
  },
}));
mock.module("./ips", () => ({
  loginBanned: async () => state.loginBanned,
  refuseBannedSignup: async () => {
    if (state.signupBanned) fail(403, "bannedFromService");
  },
}));
mock.module("../http", () => ({
  fail,
  bad,
  ipOf: (req: Request) => req.headers.get("x-forwarded-for") || "local",
}));
mock.module("../site/roles", () => ({
  roleOf: (u: typeof base | null) => (u?.isAdmin ? (u.role === "moderator" ? "moderator" : "admin") : "user"),
  configAdminClaims: async () => new Map([...state.admins].map((name, index) => [name, index + 1])),
  syncAdmins: async () => {
    state.synced++;
  },
}));
mock.module("../site/settings", () => ({ setting: async () => state.settingOpen }));
mock.module("../users/repo", () => ({
  findById: async (id: number) => {
    state.calls.push(`by-id:${id}`);
    return state.userFound;
  },
}));
mock.module("./email", () => ({ pendingEmail: async () => state.pending }));
mock.module("./password", () => ({
  passwordMatches: async (_u: unknown, password: string) => password === "correct horse" && state.passwordOk,
  confirmedBy: async (_u: unknown, password: string) => password === "correct horse" && state.passwordOk,
}));
mock.module("./repo", () => repo);
mock.module("./session", () => ({
  sessionCookie: (token: string, maxAge = 60) => `sid=${token}; Max-Age=${maxAge}`,
  clearActAsCookie: () => "act_as=; Max-Age=0",
}));
mock.module("../account/usernames", () => ({
  usernameUnavailable: async (name: string) => name === "reserved",
  aliasUser: async () => null,
  lockUsernameClaims: async () => {},
}));
mock.module("../users/appearance", () => ({ appearanceFor: async () => state.appearance }));

const service = await import("./service");

beforeEach(() => {
  state.appearance = { usernameFont: "serif", profileAccent: "#112233", profileAccentEnd: null, showCosmetics: true };
  state.openReports = 4;
  state.unread = 3;
  state.dm = { unread: 2, requests: 1 };
  state.pending = "next@example.test";
  state.userFound = { ...base };
  state.createdUserId = 42;
  state.settingOpen = true;
  state.admins = new Set();
  state.synced = 0;
  state.passwordOk = true;
  state.loginBanned = false;
  state.signupBanned = false;
  state.badgeCalls = 0;
  state.calls = [];
  service.clearBadgeCache();
});

test("me returns the profile, appearance and counters", async () => {
  const user = {
    ...base,
    isAdmin: true,
    role: "admin",
    profileLinks: '[{"label":"Site","url":"https://example.test"}]',
  };
  const me = await service.me(user as never);
  expect(me).toMatchObject({
    id: 7,
    username: "member",
    email: "member@example.test",
    realname: "Member",
    pronouns: "they",
    about: "Hello",
    country: "US",
    links: [{ label: "Site", url: "https://example.test" }],
    image: null,
    banner: null,
    admin: true,
    role: "admin",
    openReports: 4,
    unread: 3,
    dm: { unread: 2, requests: 1 },
    usernameFont: "serif",
    profileAccent: "#112233",
    emailMuted: ["news", "shouts"],
    emailVerified: true,
    pendingEmail: "next@example.test",
    hasPassword: true,
    impersonating: null,
  });
});

test("me reuses badge counts briefly instead of recounting on every visit", async () => {
  const user = { ...base, isAdmin: true };
  expect((await service.me(user as never)).openReports).toBe(4);
  expect(state.badgeCalls).toBe(3);

  state.openReports = 9;
  state.unread = 8;
  state.dm = { unread: 7, requests: 6 };
  const again = await service.me(user as never);
  expect(again).toMatchObject({ openReports: 4, unread: 3, dm: { unread: 2, requests: 1 } });
  expect(state.badgeCalls).toBe(3);

  service.clearBadgeCache();
  expect((await service.me(user as never)).openReports).toBe(9);
  expect(state.badgeCalls).toBe(6);
});

test("me falls back for invalid stored preferences and hides admin counts from members", async () => {
  const user = { ...base, theme: "neon", locale: "xx", playbackOrder: "spotify,unknown", emailVerifiedAt: null };
  const me = await service.me(user as never);
  expect(me.theme).toBe("system");
  expect(me.locale).toBe("");
  expect(me.playbackOrder).toEqual(["spotify", "youtube", "music"]);
  expect(me.openReports).toBe(0);
  expect(me.emailVerified).toBe(false);
});

test("me marks an impersonated view with the actor's name", async () => {
  const me = await service.me(base as never, { ...base, id: 1, username: "admin" } as never);
  expect(me.impersonating).toEqual({ by: "admin" });
});

test("login keys separate each account, address and unknown identity", () => {
  expect(service.loginKey("203.0.113.4", "Alice", { ...base, id: 7 } as never)).toBe("login-id:7:203.0.113.4");
  expect(service.loginKey("203.0.113.4", "  Alice@Example.TEST ", null)).toBe(
    "login-id:as:alice@example.test:203.0.113.4"
  );
});

test("email validation requires a plain dotted address", () => {
  for (const email of ["a@b.co", "first.last+tag@sub.example.test"]) expect(service.validEmail(email)).toBe(true);
  for (const email of ["", "a@b", "a b@c.de", "@b.co", "a@.co", "a@b.co\n", "a@@b.co"]) {
    expect(service.validEmail(email)).toBe(false);
  }
});

test("starting a session stores it and sends the session and impersonation cookies", async () => {
  const headers = new Headers();
  await service.startSession(headers, 7);
  expect(state.calls).toHaveLength(1);
  const [, token] = state.calls[0]!.split(":");
  expect(token).toMatch(/^[a-f0-9]{48}$/);
  expect(headers.getSetCookie()).toEqual([`sid=${token}; Max-Age=60`, "act_as=; Max-Age=0"]);
});

test("ending a session deletes the token and clears both cookies", async () => {
  const headers = new Headers();
  await service.endSession(headers, "token");
  expect(state.calls).toEqual(["delete-session:token"]);
  expect(headers.getSetCookie()).toEqual(["sid=; Max-Age=0", "act_as=; Max-Age=0"]);

  const anonymous = new Headers();
  await service.endSession(anonymous);
  expect(state.calls).toHaveLength(1);
  expect(anonymous.getSetCookie()).toEqual(["sid=; Max-Age=0", "act_as=; Max-Age=0"]);
});

test("new accounts need a valid free username, a valid free email and open registrations", async () => {
  await service.checkNewAccount("newuser", "new@example.test", "203.0.113.4");
  await expect(service.checkNewAccount("ab", "new@example.test", "203.0.113.4")).rejects.toMatchObject({
    status: 400,
    key: "invalidUsername",
  });
  await expect(service.checkNewAccount("newuser", "not-an-email", "203.0.113.4")).rejects.toMatchObject({
    status: 400,
    key: "enterValidEmailAddress",
  });
  await expect(service.checkNewAccount("reserved", "new@example.test", "203.0.113.4")).rejects.toMatchObject({
    status: 400,
    key: "usernameTaken",
  });
  await expect(service.checkNewAccount("newuser", "taken@example.test", "203.0.113.4")).rejects.toMatchObject({
    status: 400,
    key: "accountEmailAlreadyExists",
  });
});

test("closed registrations let configured admins through", async () => {
  state.settingOpen = false;
  await expect(service.checkNewAccount("newuser", "new@example.test", "203.0.113.4")).rejects.toMatchObject({
    status: 403,
    key: "registrationsClosedMoment",
  });
  state.admins = new Set(["newuser"]);
  await service.checkNewAccount("newuser", "new@example.test", "203.0.113.4");
});

test("a banned address or email cannot sign up", async () => {
  state.signupBanned = true;
  await expect(service.checkNewAccount("newuser", "new@example.test", "203.0.113.4")).rejects.toMatchObject({
    status: 403,
    key: "bannedFromService",
  });
});

test("creating an account syncs configured admins and reloads the row", async () => {
  const user = await service.createAccount("newuser", "new@example.test", "hash", "en");
  expect(user.id).toBe(7);
  expect(state.synced).toBe(1);
  expect(state.calls).toEqual(["create-user", "by-id:42"]);
});

test("an account that disappeared after creation is a server error", async () => {
  state.userFound = null;
  await expect(service.createAccount("newuser", "new@example.test", "hash", "en")).rejects.toMatchObject({
    status: 500,
    key: "somethingWentWrong",
  });
});

test("signing up rejects a short password before any other work", async () => {
  await expect(service.signUp("newuser", "new@example.test", "short", "en", "203.0.113.4")).rejects.toMatchObject({
    status: 400,
    key: "passwordsNeedLeast8Characters",
  });
  expect(state.calls).toEqual([]);
});

test("signing up hashes the password and creates an unverified account", async () => {
  const user = await service.signUp("newuser", "new@example.test", "long enough", "en", "203.0.113.4");
  expect(user.id).toBe(7);
  expect(state.calls).toEqual(["email:new@example.test", "create-user", "by-id:42"]);
});

test("logging in requires a matching password and an unbanned account", async () => {
  expect((await service.logIn("  Member ", "correct horse", "203.0.113.4")).id).toBe(7);
  expect(state.calls).toContain("find:member");

  state.passwordOk = false;
  await expect(service.logIn("member", "wrong", "203.0.113.4")).rejects.toMatchObject({
    status: 401,
    key: "wrongUsernamePassword",
  });

  state.passwordOk = true;
  state.userFound = { ...base, banned: true };
  await expect(service.logIn("member", "correct horse", "203.0.113.4")).rejects.toMatchObject({
    status: 403,
    key: "accountBanned",
  });
});

test("logging in reuses the account the route already loaded", async () => {
  state.userFound = null;
  const user = await service.logIn("member", "correct horse", "203.0.113.4", { ...base } as never);
  expect(user.id).toBe(7);
  expect(state.calls).toEqual([]);

  await expect(service.logIn("member", "correct horse", "203.0.113.4", null)).rejects.toMatchObject({
    status: 401,
    key: "wrongUsernamePassword",
  });
  expect(state.calls).toEqual([]);
});

test("a banned network is refused after the password checks", async () => {
  state.loginBanned = true;
  await expect(service.logIn("member", "correct horse", "203.0.113.4")).rejects.toMatchObject({
    status: 403,
    key: "bannedFromService",
  });
});

test("an unknown account fails with the same message as a wrong password", async () => {
  state.userFound = null;
  await expect(service.logIn("nobody", "correct horse", "203.0.113.4")).rejects.toMatchObject({
    status: 401,
    key: "wrongUsernamePassword",
  });
});
