import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Ctx } from "../http";
import type { User } from "../users/repo";
import { digest } from "../util";
import { recoveryCodes, totpCode } from "./totp-code";

type Query = { sql: string; params: unknown[] };
const SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

const state = {
  factor: null as { userId: number; secret: string; recovery: string; lastStep: number } | null,
  updateRows: [[7]] as unknown[][],
  insertRows: [[7]] as unknown[][],
  kvSaved: true,
  kvValue: null as unknown,
  taken: null as unknown,
  calls: [] as string[],
  queries: [] as Query[],
};

const tx = drizzle(async (sql, params) => {
  state.queries.push({ sql, params });
  if (sql.startsWith('select "user_id", "secret", "recovery", "last_step" from "user_totp"'))
    return {
      rows: state.factor
        ? [[state.factor.userId, state.factor.secret, state.factor.recovery, state.factor.lastStep]]
        : [],
    };
  if (sql.startsWith('update "user_totp"') && sql.includes('"last_step"')) return { rows: state.updateRows };
  if (sql.startsWith('update "user_totp"') && sql.includes('"recovery"')) return { rows: state.updateRows };
  if (sql.startsWith('insert into "user_totp"')) return { rows: state.insertRows };
  if (sql.startsWith('delete from "sessions"')) return { rows: [] };
  throw new Error(`Unexpected query: ${sql}`);
});

Object.defineProperty(tx, "transaction", {
  value: async (fn: (connection: unknown) => Promise<unknown>) => fn(tx),
});
const db = tx;

const user = {
  id: 7,
  username: "member",
  passwordHash: "hash",
  banned: false,
  isAdmin: false,
  role: "user",
} as User;

mock.module("../db/client", () => ({ db, transact: async <T>(fn: (tx: unknown) => Promise<T>) => fn(tx) }));
mock.module("../http", () => ({
  fail: (status: number, key: string) => {
    throw Object.assign(new Error(key), { status, key });
  },
}));
mock.module("../kv", () => ({
  getJson: async (key: string) => {
    state.calls.push(`get:${key}`);
    return state.kvValue;
  },
  takeJson: async (key: string) => {
    state.calls.push(`take:${key}`);
    return state.taken;
  },
  trySetJson: async (key: string, value: unknown) => {
    state.calls.push(`set:${key}:${JSON.stringify(value)}`);
    return state.kvSaved;
  },
}));
mock.module("../seal", () => ({
  seal: (plain: string) => `sealed:${plain}`,
  unseal: (sealed: string) => (sealed.startsWith("sealed:") ? sealed.slice(7) : null),
}));
mock.module("./session", () => ({
  SECURE: "; Secure",
  hexCookie: (req: Request, name: string) =>
    new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(req.headers.get("cookie") || "")?.[1] ?? "",
}));
mock.module("./service", () => ({
  me: async (u: User) => {
    state.calls.push(`me:${u.id}`);
    return { username: u.username };
  },
  startSession: async (headers: Headers, userId: number, req?: Request) => {
    state.calls.push(`start:${userId}:${req ? "req" : "no-req"}`);
    headers.append("Set-Cookie", "sid=new");
  },
}));

const totp = await import("./totp");

const ctx = (cookie = "") =>
  ({
    req: new Request("https://sonosphere.test/api/auth/login", { headers: cookie ? { cookie } : {} }),
    headers: new Headers(),
  }) as Ctx;

beforeEach(() => {
  state.factor = null;
  state.updateRows = [[7]];
  state.insertRows = [[7]];
  state.kvSaved = true;
  state.kvValue = null;
  state.taken = null;
  state.calls = [];
  state.queries = [];
});

test("a factor is read for its user or reported as absent", async () => {
  expect(await totp.factorOf(7)).toBeNull();
  state.factor = { userId: 7, secret: "sealed:secret", recovery: "[]", lastStep: 1 };
  expect((await totp.factorOf(7))?.lastStep).toBe(1);
  expect(state.queries[1]!.params).toEqual([7]);
});

test("login without a factor starts a session and returns the profile", async () => {
  const c = ctx();
  const result = await totp.finishLogin(c, user, "/library");
  expect((result as { user?: { username?: string } }).user?.username).toBe("member");
  expect(state.calls).toEqual(["start:7:req", "me:7"]);
  expect(c.headers.getSetCookie()).toEqual(["sid=new"]);
});

test("login with a factor saves a short-lived challenge and asks for the code", async () => {
  state.factor = { userId: 7, secret: "sealed:secret", recovery: "[]", lastStep: 1 };
  const c = ctx();
  const result = await totp.finishLogin(c, user, "/library");
  expect(result).toEqual({ twoFactor: true });
  const call = state.calls.find((entry) => entry.startsWith("set:totp:login:"))!;
  expect(call).toContain(`"userId":7`);
  expect(call).toContain('"passwordHash":"hash"');
  expect(call).toContain('"secret":"sealed:secret"');
  expect(call).toContain('"next":"/library"');
  expect(c.headers.getSetCookie()[0]).toStartWith("two_factor=");
  expect(c.headers.getSetCookie()[0]).toContain("Path=/api/auth");
  expect(c.headers.getSetCookie()[0]).toContain("Max-Age=300");
});

test("a challenge that cannot be stored is a temporary outage", async () => {
  state.factor = { userId: 7, secret: "sealed:secret", recovery: "[]", lastStep: 1 };
  state.kvSaved = false;
  await expect(totp.startLogin(ctx(), user, "/")).rejects.toMatchObject({
    status: 503,
    key: "authTemporarilyUnavailable",
  });
});

test("a pending login is read from the cookie's challenge", async () => {
  expect(await totp.pendingLogin(ctx().req)).toBeNull();
  expect(state.calls).toEqual([]);

  state.kvValue = { userId: 7 };
  expect((await totp.pendingLogin(ctx("two_factor=deadbeef").req))?.userId).toBe(7);
  expect(state.calls).toEqual([`get:totp:login:${digest("deadbeef")}`]);
});

test("consuming a login deletes the challenge and clears the cookie", async () => {
  const c = ctx("two_factor=deadbeef");
  expect(state.taken).toBeNull();
  expect(await totp.consumeLogin(c)).toBe(false);
  expect(c.headers.getSetCookie()).toEqual([]);
  expect(state.calls).toEqual([`take:totp:login:${digest("deadbeef")}`]);

  state.taken = { userId: 7 };
  expect(await totp.consumeLogin(c)).toBe(true);
  expect(state.calls).toEqual([`take:totp:login:${digest("deadbeef")}`, `take:totp:login:${digest("deadbeef")}`]);
  expect(c.headers.getSetCookie()).toEqual(["two_factor=; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=0; Secure"]);
});

test("a current TOTP code is accepted once and stored as the last step", async () => {
  const step = Math.floor(Date.now() / 1000 / 30);
  const factor = { userId: 7, secret: `sealed:${SECRET}`, recovery: "[]", lastStep: step - 1 };
  expect(await totp.useFactor(factor, totpCode(SECRET, step))).toBe(true);
  const update = state.queries[0]!;
  expect(update.sql).toStartWith('update "user_totp"');
  expect(update.params).toContain(step);
  expect(update.sql).toContain('"last_step" <');

  state.updateRows = [];
  expect(await totp.useFactor(factor, totpCode(SECRET, step))).toBe(false);
  expect(await totp.useFactor(factor, "not-a-code")).toBe(false);
  expect(await totp.useFactor(factor, 123456)).toBe(false);
});

test("an unknown sealed secret never matches a code", async () => {
  const factor = { userId: 7, secret: "not-sealed", recovery: "[]", lastStep: 0 };
  expect(await totp.useFactor(factor, "123456")).toBe(false);
  expect(state.queries).toEqual([]);
});

test("a recovery code is removed after it is used and must match exactly", async () => {
  const [code, other] = recoveryCodes();
  const factor = {
    userId: 7,
    secret: "sealed:secret",
    recovery: JSON.stringify([digest(code!), digest(other!)]),
    lastStep: 0,
  };

  state.updateRows = [[7]];
  expect(await totp.useFactor(factor, code!)).toBe(true);
  expect(JSON.parse(state.queries[0]!.params[0] as string)).toEqual([digest(other!)]);

  state.updateRows = [];
  expect(await totp.useFactor(factor, other!)).toBe(false);
  expect(await totp.useFactor(factor, "0123456789abcdef")).toBe(false);
  expect(await totp.useFactor(factor, "not-hex")).toBe(false);
});

test("requiring a factor rejects missing and invalid codes and returns the factor when valid", async () => {
  await expect(totp.requireFactor(7, "123456")).rejects.toMatchObject({ status: 401, key: "invalidTwoFactorCode" });

  const step = Math.floor(Date.now() / 1000 / 30);
  state.factor = { userId: 7, secret: `sealed:${SECRET}`, recovery: "[]", lastStep: step - 1 };
  const factor = await totp.requireFactor(7, totpCode(SECRET, step));
  expect(factor.userId).toBe(7);
});

test("new recovery codes are ten codes with digest hashes", () => {
  const { codes, hashes } = totp.newRecovery();
  expect(codes).toHaveLength(10);
  expect(JSON.parse(hashes)).toEqual(codes.map(digest));
});

test("enabling a factor stores it and keeps only the proving session", async () => {
  const result = await totp.enableFactor(7, SECRET, 12, "session-token");
  expect(result.codes).toHaveLength(10);

  const insert = state.queries.find((query) => query.sql.startsWith('insert into "user_totp"'))!;
  expect(insert.params).toContain(7);
  expect(insert.params).toContain(`sealed:${SECRET}`);
  expect(insert.params).toContain(12);
  expect(insert.sql).toContain("on conflict do nothing");

  const remove = state.queries.find((query) => query.sql.startsWith('delete from "sessions"'))!;
  expect(remove.params).toEqual([7, digest("session-token")]);
});

test("enabling twice is refused", async () => {
  state.insertRows = [];
  await expect(totp.enableFactor(7, SECRET, 12, "session-token")).rejects.toMatchObject({
    status: 400,
    key: "twoFactorAlreadyEnabled",
  });
});
