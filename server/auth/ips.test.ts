import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Viewer } from "../http";

type Query = { sql: string; params: unknown[] };

const state = {
  recentIps: [] as string[],
  userIps: [] as { ip: string; firstAt: number; lastAt: number }[],
  bannedSince: null as number | null,
  marked: [] as string[],
  shares: [] as { ip: string; username: string }[],
  staff: false,
  queries: [] as Query[],
};

const tx = drizzle(async (sql, params) => {
  state.queries.push({ sql, params });
  if (sql.startsWith('insert into "user_ips"')) return { rows: [] };
  if (sql.startsWith('select "ip" from "user_ips" where')) return { rows: state.recentIps.map((ip) => [ip]) };
  if (sql.startsWith('insert into "ban_marks"')) return { rows: [] };
  if (sql.startsWith('delete from "ban_marks"')) return { rows: [] };
  if (sql.startsWith('select min("created_at")')) return { rows: [[state.bannedSince]] };
  if (sql.startsWith('select "user_id", "ip", "first_at", "last_at"')) {
    return {
      rows: state.userIps.map((row) => [7, row.ip, row.firstAt, row.lastAt]),
    };
  }
  if (sql.startsWith('select "value" from "ban_marks"')) return { rows: state.marked.map((value) => [value]) };
  if (sql.startsWith('select "user_ips"."ip", "users"."username"')) {
    return { rows: state.shares.map((row) => [row.ip, row.username]) };
  }
  if (sql.startsWith('delete from "user_ips"')) return { rows: [] };
  throw new Error(`Unexpected query: ${sql}`);
});

Object.defineProperty(tx, "transaction", {
  value: async (fn: (connection: unknown) => Promise<unknown>) => fn(tx),
});
const db = tx;

mock.module("../db/client", () => ({ db, transact: async <T>(fn: (tx: unknown) => Promise<T>) => fn(tx) }));
mock.module("../http", () => ({
  fail: (status: number, key: string) => {
    throw Object.assign(new Error(key), { status, key });
  },
}));
mock.module("../site/roles", () => ({
  isStaff: (u: Viewer | null) => state.staff && !!u,
}));

const ips = await import("./ips");

const user = {
  id: 7,
  username: "member",
  email: "Member.Name+tag@GoogleMail.com",
  registeredAt: 100,
  isAdmin: false,
  role: "user",
  banned: false,
} as Viewer;

beforeEach(() => {
  state.recentIps = [];
  state.userIps = [];
  state.bannedSince = null;
  state.marked = [];
  state.shares = [];
  state.staff = false;
  state.queries = [];
});

test("canonical emails drop case, dots and plus tags and normalize Gmail", () => {
  expect(ips.canonicalEmail("Member.Name+tag@GoogleMail.com")).toBe("membername@gmail.com");
  expect(ips.canonicalEmail("First.Last+news@Example.TEST")).toBe("firstlast@example.test");
  expect(ips.canonicalEmail("no-dots@example.test")).toBe("no-dots@example.test");
  expect(ips.canonicalEmail("a+b+c@example.test")).toBe("a@example.test");
});

test("noting an address cleans it and skips invalid addresses", async () => {
  ips.noteIp({ ...user, id: 101 } as Viewer, "203.0.113.5");
  ips.noteIp({ ...user, id: 102 } as Viewer, "::ffff:198.51.100.9");
  ips.noteIp({ ...user, id: 103 } as Viewer, "2001:0db8:0000:0000:0000:0000:0000:0001");
  ips.noteIp({ ...user, id: 104 } as Viewer, "not-an-ip");
  await Bun.sleep(0);

  expect(state.queries.map((query) => query.params[1])).toEqual([
    "203.0.113.5",
    "198.51.100.9",
    "2001:db8:0:0:0:0:0:1",
  ]);
  expect(state.queries[0]!.sql).toStartWith('insert into "user_ips"');
});

test("the same address is not noted again within an hour", async () => {
  ips.noteIp({ ...user, id: 201 } as Viewer, "203.0.113.7");
  ips.noteIp({ ...user, id: 201 } as Viewer, "203.0.113.7");
  await Bun.sleep(0);
  expect(state.queries).toHaveLength(1);
});

test("banning records every recent network once plus the canonical email", async () => {
  state.recentIps = ["203.0.113.5", "198.51.100.9", "2001:db8:1:2:3:4:5:6", "2001:db8:1:2:9:9:9:9"];
  await ips.markBan(tx as never, user);

  const insert = state.queries.find((query) => query.sql.startsWith('insert into "ban_marks"'))!;
  const marks = insert.params as string[];
  expect(marks).toContain("203.0.113.5");
  expect(marks).toContain("198.51.100.9");
  expect(marks).toContain("2001:db8:1:2::/64");
  expect(marks).toContain("membername@gmail.com");
  expect(marks.filter((value) => value === "2001:db8:1:2::/64")).toHaveLength(1);
  expect(insert.sql).toContain("on conflict do nothing");
});

test("imported placeholder addresses are not banned by email", async () => {
  await ips.markBan(tx as never, { ...user, email: "imported@x.invalid" } as Viewer);
  expect(state.queries.some((query) => query.sql.startsWith('insert into "ban_marks"'))).toBe(false);
});

test("removing a ban deletes its marks", async () => {
  await ips.unmarkBan(tx as never, 7);
  expect(state.queries[0]!.sql).toStartWith('delete from "ban_marks"');
  expect(state.queries[0]!.params).toEqual([7]);
});

test("email bans are found by canonical address", async () => {
  state.bannedSince = 123;
  expect(await ips.emailBanned("Member.Name+tag@GoogleMail.com")).toBe(true);
  expect(state.queries[0]!.params).toEqual(["email", "membername@gmail.com"]);

  state.bannedSince = null;
  expect(await ips.emailBanned("other@example.test")).toBe(false);
});

test("refusing banned emails and signups reports a ban", async () => {
  state.bannedSince = 1;
  await expect(ips.refuseBannedEmail("member@example.test")).rejects.toMatchObject({
    status: 403,
    key: "bannedFromService",
  });
  await expect(ips.refuseBannedSignup("member@example.test", "203.0.113.5")).rejects.toMatchObject({
    status: 403,
    key: "bannedFromService",
  });

  state.bannedSince = null;
  await expect(ips.refuseBannedSignup("member@example.test", "203.0.113.5")).resolves.toBeUndefined();
});

test("a banned network blocks only accounts registered after the ban and never staff", async () => {
  state.bannedSince = 100;
  expect(await ips.loginBanned({ ...user, registeredAt: 100 } as Viewer, "203.0.113.5")).toBe(true);
  expect(await ips.loginBanned({ ...user, registeredAt: 99 } as Viewer, "203.0.113.5")).toBe(false);
  expect(await ips.loginBanned({ ...user, registeredAt: 200 } as Viewer, "not-an-ip")).toBe(false);

  state.staff = true;
  expect(await ips.loginBanned({ ...user, registeredAt: 200 } as Viewer, "203.0.113.5")).toBe(false);
});

test("the IP list masks addresses and marks banned and shared networks", async () => {
  state.userIps = [
    { ip: "203.0.113.5", firstAt: 10, lastAt: 20 },
    { ip: "2001:db8:1:2:3:4:5:6", firstAt: 30, lastAt: 40 },
  ];
  state.marked = ["203.0.113.5", "2001:db8:1:2::/64"];
  state.shares = [
    { ip: "203.0.113.5", username: "other" },
    { ip: "203.0.113.5", username: "other" },
    { ip: "203.0.113.5", username: "third" },
  ];

  expect(await ips.ipsOf(7)).toEqual([
    { masked: "203.0.x.x", firstAt: 10, lastAt: 20, banned: true, shared: ["other", "third"] },
    { masked: "2001:db8:1::x", firstAt: 30, lastAt: 40, banned: true, shared: [] },
  ]);
});

test("no recorded addresses means no further queries", async () => {
  expect(await ips.ipsOf(7)).toEqual([]);
  expect(state.queries).toHaveLength(1);
});

test("old addresses are dropped by last seen time", async () => {
  await ips.dropOldIps();
  expect(state.queries[0]!.sql).toStartWith('delete from "user_ips"');
  expect(state.queries[0]!.sql).toContain('"last_at" <');
});
