import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Viewer } from "../http";

const dbState = {
  updateRows: [[7]] as unknown[][],
  queries: [] as { sql: string; params: unknown[] }[],
};

const tx = drizzle(async (sql, params) => {
  dbState.queries.push({ sql, params });
  if (sql.startsWith('delete from "user_totp"')) return { rows: [] };
  if (sql.startsWith('update "user_totp"')) return { rows: dbState.updateRows };
  throw new Error(`Unexpected query: ${sql}`);
});

const member = {
  id: 7,
  username: "member",
  passwordHash: "hash",
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
} as Viewer;

let httpFail = (status: number, key: string): never => {
  throw new Error(`fail not ready: ${status} ${key}`);
};

const state = {
  user: member as Viewer | null,
  actor: member as Viewer | null,
  token: "",
  factor: null as { userId: number; secret: string; recovery: string; lastStep: number } | null,
  pending: null as { userId: number; next: string } | null,
  setupSecret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ" as string | null,
  passwordOk: true,
  codeOk: true,
  consumeOk: true,
  loginBanned: false,
  loginUser: member as Viewer | null,
  calls: [] as string[],
  tickets: [] as unknown[],
  setups: [] as unknown[],
  sessions: [] as { userId: number }[],
};

mock.module("../db/client", () => ({ db: tx, transact: async <T>(fn: (tx: unknown) => Promise<T>) => fn(tx) }));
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
  attempt: async () => true,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
mock.module("../guards", () => ({
  owner: (c: { user: Viewer | null }) => c.user ?? httpFail(401, "needLogin"),
}));
mock.module("../users/repo", () => ({ findById: async () => state.loginUser }));
mock.module("./totp-setup", () => ({
  setupTicket: (userId: number, session: string, passwordHash: string, secret: string) => {
    state.tickets.push({ userId, session, passwordHash, secret });
    return "ticket";
  },
  setupSecret: () => state.setupSecret,
}));
mock.module("./ips", () => ({ loginBanned: async () => state.loginBanned }));
mock.module("./service", () => ({
  confirmedBy: async (_u: unknown, password: string) => state.passwordOk && password === "correct",
  me: async (u: Viewer) => {
    state.calls.push(`me:${u.id}`);
    return { username: u.username };
  },
  startSession: async (_headers: Headers, userId: number) => {
    state.sessions.push({ userId });
    state.calls.push(`start:${userId}`);
  },
}));
mock.module("./totp", () => ({
  consumeLogin: async () => {
    state.calls.push("consume");
    return state.consumeOk;
  },
  enableFactor: async (userId: number, secret: string, step: number, session: string) => {
    state.calls.push(`enable:${userId}:${secret}:${step}:${session}`);
    return { codes: ["one", "two"] };
  },
  factorOf: async () => state.factor,
  newRecovery: () => ({ codes: ["new-one", "new-two"], hashes: "[]" }),
  pendingLogin: async () => state.pending,
  requireFactor: async (userId: number, code: unknown) => {
    state.calls.push(`require:${userId}:${String(code)}`);
    if (!state.codeOk) httpFail(401, "invalidTwoFactorCode");
    return state.factor;
  },
  useFactor: async (factor: unknown, code: unknown) => {
    state.calls.push(`use:${String(code)}`);
    return state.codeOk;
  },
}));
mock.module("./totp-code", () => ({
  authenticatorUri: (secret: string, username: string) => `otpauth://${username}?secret=${secret}`,
  newTotpSecret: () => "NEWSECRET",
  totpStep: (secret: string, code: string) => (state.codeOk ? 12 : null),
}));

const { router } = await import("./totp-routes");
const { HttpError } = await import("../http");
httpFail = (status: number, key: string): never => {
  throw new HttpError(status, key as never, 0);
};

function request(path: string, method = "GET", body?: Record<string, unknown>) {
  return router.handle(
    new Request(`https://sonosphere.test${path}`, {
      method,
      headers: {
        ...(body ? { "content-type": "application/json" } : {}),
        "x-forwarded-for": "203.0.113.9",
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  );
}

beforeEach(() => {
  state.user = { ...member };
  state.actor = state.user;
  state.token = "session-token";
  state.factor = null;
  state.pending = null;
  state.setupSecret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  state.passwordOk = true;
  state.codeOk = true;
  state.consumeOk = true;
  state.loginBanned = false;
  state.loginUser = { ...member };
  state.calls = [];
  state.tickets = [];
  state.setups = [];
  state.sessions = [];
  dbState.updateRows = [[7]];
  dbState.queries = [];
});

test("the status endpoint reports whether 2FA is on and how many codes remain", async () => {
  let response = await request("/api/me/totp");
  expect(await response.json()).toEqual({ enabled: false, recoveryRemaining: 0 });

  state.factor = { userId: 7, secret: "secret", recovery: JSON.stringify(["a", "b", "c"]), lastStep: 0 };
  response = await request("/api/me/totp");
  expect(await response.json()).toEqual({ enabled: true, recoveryRemaining: 3 });
});

test("setup needs an account with a password and the right password", async () => {
  state.user = { ...member, passwordHash: "" };
  state.actor = state.user;
  const noPassword = await request("/api/me/totp/setup", "POST", {});
  expect(noPassword.status).toBe(403);

  state.user = { ...member };
  state.actor = state.user;
  state.passwordOk = false;
  const wrong = await request("/api/me/totp/setup", "POST", { password: "wrong" });
  expect(wrong.status).toBe(400);
  expect(state.tickets).toEqual([]);
});

test("setup refuses to replace an existing factor", async () => {
  state.factor = { userId: 7, secret: "secret", recovery: "[]", lastStep: 0 };
  const response = await request("/api/me/totp/setup", "POST", { password: "correct" });
  expect(response.status).toBe(400);
  expect(state.tickets).toEqual([]);
});

test("setup returns a new secret, URI and signed ticket", async () => {
  const response = await request("/api/me/totp/setup", "POST", { password: "correct" });
  expect(await response.json()).toEqual({
    secret: "NEWSECRET",
    uri: "otpauth://member?secret=NEWSECRET",
    ticket: "ticket",
  });
  expect(state.tickets).toEqual([{ userId: 7, session: "session-token", passwordHash: "hash", secret: "NEWSECRET" }]);
});

test("enabling needs a password, a valid ticket and a matching code", async () => {
  state.user = { ...member, passwordHash: "" };
  state.actor = state.user;
  expect((await request("/api/me/totp/enable", "POST", { ticket: "ticket", code: "123456" })).status).toBe(403);

  state.user = { ...member };
  state.actor = state.user;
  state.setupSecret = null;
  expect((await request("/api/me/totp/enable", "POST", { ticket: "ticket", code: "123456" })).status).toBe(400);

  state.setupSecret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  state.codeOk = false;
  expect((await request("/api/me/totp/enable", "POST", { ticket: "ticket", code: "123456" })).status).toBe(400);
  expect(state.calls).toEqual([]);
});

test("enabling stores the factor and returns recovery codes", async () => {
  const response = await request("/api/me/totp/enable", "POST", { ticket: "ticket", code: "123456" });
  expect(await response.json()).toEqual({ codes: ["one", "two"] });
  expect(state.calls).toEqual(["enable:7:GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ:12:session-token"]);
});

test("disabling requires a valid code and deletes only that factor", async () => {
  state.codeOk = false;
  expect((await request("/api/me/totp/disable", "POST", { code: "000000" })).status).toBe(401);
  expect(dbState.queries).toEqual([]);

  state.codeOk = true;
  state.factor = { userId: 7, secret: "secret", recovery: "[]", lastStep: 3 };
  const response = await request("/api/me/totp/disable", "POST", { code: "123456" });
  expect(await response.json()).toEqual({ ok: true });
  expect(dbState.queries[0]!.sql).toStartWith('delete from "user_totp"');
  expect(dbState.queries[0]!.params).toEqual([7, "secret"]);
});

test("recovery codes are regenerated only for a valid factor", async () => {
  state.codeOk = false;
  expect((await request("/api/me/totp/recovery", "POST", { code: "000000" })).status).toBe(401);

  state.codeOk = true;
  state.factor = { userId: 7, secret: "secret", recovery: "[]", lastStep: 0 };
  dbState.updateRows = [];
  expect((await request("/api/me/totp/recovery", "POST", { code: "123456" })).status).toBe(400);

  dbState.updateRows = [[7]];
  const response = await request("/api/me/totp/recovery", "POST", { code: "123456" });
  expect(await response.json()).toEqual({ codes: ["new-one", "new-two"] });
  expect(dbState.queries.at(-1)!.params).toEqual(["[]", 7, "secret"]);
});

test("a 2FA login needs a live pending challenge", async () => {
  const response = await request("/api/auth/totp", "POST", { code: "123456" });
  expect(response.status).toBe(401);
  expect(state.calls).toEqual([]);
});

test("a 2FA login refuses a banned or missing account and a changed factor", async () => {
  state.pending = { userId: 7, next: "/library" };
  state.loginUser = null;
  expect((await request("/api/auth/totp", "POST", { code: "123456" })).status).toBe(401);

  state.loginUser = { ...member, banned: true };
  expect((await request("/api/auth/totp", "POST", { code: "123456" })).status).toBe(401);

  state.loginUser = { ...member };
  state.loginBanned = true;
  expect((await request("/api/auth/totp", "POST", { code: "123456" })).status).toBe(401);

  state.loginBanned = false;
  state.factor = { userId: 7, secret: "other-secret", recovery: "[]", lastStep: 0 };
  expect((await request("/api/auth/totp", "POST", { code: "123456" })).status).toBe(401);

  state.loginUser = { ...member, passwordHash: "changed" };
  state.factor = { userId: 7, secret: "secret", recovery: "[]", lastStep: 0 };
  state.pending = { userId: 7, next: "/library", passwordHash: "hash", secret: "secret" } as never;
  expect((await request("/api/auth/totp", "POST", { code: "123456" })).status).toBe(401);
});

test("a 2FA login refuses a bad code and a consumed challenge", async () => {
  state.pending = { userId: 7, next: "/library", passwordHash: "hash", secret: "secret" } as never;
  state.factor = { userId: 7, secret: "secret", recovery: "[]", lastStep: 0 };
  state.codeOk = false;
  expect((await request("/api/auth/totp", "POST", { code: "123456" })).status).toBe(400);

  state.codeOk = true;
  state.consumeOk = false;
  expect((await request("/api/auth/totp", "POST", { code: "123456" })).status).toBe(401);
  expect(state.sessions).toEqual([]);
});

test("a valid 2FA code starts a session and returns the stored next path", async () => {
  state.pending = { userId: 7, next: "/library", passwordHash: "hash", secret: "secret" } as never;
  state.factor = { userId: 7, secret: "secret", recovery: "[]", lastStep: 0 };
  const response = await request("/api/auth/totp", "POST", { code: "123456" });
  expect(await response.json()).toEqual({ user: { username: "member" }, next: "/library" });
  expect(state.calls).toEqual(["use:123456", "consume", "start:7", "me:7"]);
  expect(state.sessions).toEqual([{ userId: 7 }]);
});
