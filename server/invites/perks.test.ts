import { beforeEach, expect, mock, test } from "bun:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pg-proxy";

type Query = { sql: string; params: unknown[] };

const state = {
  counts: new Map<number, number>(),
  rows: [] as unknown[][],
  queries: [] as Query[],
  events: [] as string[],
  error: null as Error | null,
};

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  if (state.error) throw state.error;
  if (query.startsWith('select "user_id", "cosmetic_id"')) state.events.push("held");
  if (query.startsWith('select "id" from "users"')) state.events.push("lock-user");
  if (query.startsWith('delete from "user_cosmetics"')) state.events.push("delete-grant");
  if (query.startsWith('delete from "user_equipped"')) state.events.push("delete-equipped");
  if (query.startsWith('insert into "user_cosmetics"')) state.events.push("grant");
  return { rows: state.rows.shift() ?? [] };
});

const db = Object.assign(tx, {
  transaction: async <T>(job: (inner: typeof tx) => Promise<T>): Promise<T> => job(tx),
});

mock.module("../db/client", () => ({
  db,
  transact: (fn: (inner: typeof tx) => Promise<unknown>) => db.transaction(fn),
  retrySql: async (fn: () => Promise<unknown>) => fn(),
}));
mock.module("./repo", () => ({
  inviteCounts: async () => state.counts,
}));
mock.module("../cosmetics/catalog", () => ({
  INVITE_GRANT_NOTE: "invite tier",
  inviteGrant: sql`"note" = 'invite tier'`,
  seedCatalog: async () => {
    state.events.push("seed");
  },
}));

const { syncInviteCosmetics } = await import("./perks");

const granted = () => {
  const values = state.queries.find(({ sql }) => sql.startsWith('insert into "user_cosmetics"'));
  if (!values) return [];
  return values.params.flatMap((value, index) => (index % 4 === 1 ? [value] : [])) as string[];
};

beforeEach(() => {
  state.counts = new Map();
  state.rows = [];
  state.queries = [];
  state.events = [];
  state.error = null;
});

test("grants every cosmetic unlocked by the invite tier", async () => {
  state.counts = new Map([[7, 5]]);

  await syncInviteCosmetics();

  expect(state.events).toEqual(["seed", "held", "grant"]);
  expect(granted()).toEqual(["frame.vinyl", "scrob.notes", "name.shimmer", "fx.fireflies"]);
  const insert = state.queries.find(({ sql }) => sql.startsWith('insert into "user_cosmetics"'))!;
  expect(insert.sql).toContain("on conflict do nothing");
  expect(insert.params).toHaveLength(16);
  for (let i = 0; i < insert.params.length; i += 4) {
    expect(insert.params[i]).toBe(7);
    expect(insert.params[i + 2]).toBeNumber();
    expect(insert.params[i + 3]).toBe("invite tier");
  }
});

test("revokes and unequips multiple grants with one lock per user", async () => {
  state.counts = new Map([[7, 1]]);
  state.rows = [
    [
      [7, "frame.vinyl"],
      [7, "name.halo"],
      [7, "fx.fireflies"],
    ],
    [],
    [
      [7, "name.halo"],
      [7, "fx.fireflies"],
    ],
    [],
  ];

  await syncInviteCosmetics();

  expect(state.events).toEqual(["seed", "held", "lock-user", "delete-grant", "delete-equipped", "grant"]);
  const deletion = state.queries.find(({ sql }) => sql.startsWith('delete from "user_cosmetics"'))!;
  expect(deletion.params).toEqual([7, "name.halo", 7, "fx.fireflies"]);
  expect(granted()).toEqual(["frame.vinyl", "scrob.notes"]);
});

test("does not unequip a grant that disappeared before the delete", async () => {
  state.counts = new Map();
  state.rows = [[[7, "name.halo"]], [], []];

  await syncInviteCosmetics();

  expect(state.events).toEqual(["seed", "held", "lock-user", "delete-grant"]);
  expect(state.queries.some(({ sql }) => sql.startsWith('insert into "user_cosmetics"'))).toBe(false);
});

test("a user with no counted invites keeps no invite grants", async () => {
  state.counts = new Map([[7, 0]]);
  state.rows = [[[7, "frame.vinyl"]], [], [[7, "frame.vinyl"]], []];

  await syncInviteCosmetics();

  expect(state.events).toEqual(["seed", "held", "lock-user", "delete-grant", "delete-equipped"]);
  expect(state.queries.some(({ sql }) => sql.startsWith('insert into "user_cosmetics"'))).toBe(false);
});

test("a database failure aborts the sync", async () => {
  state.counts = new Map([[7, 1]]);
  state.error = new Error("database offline");

  await expect(syncInviteCosmetics()).rejects.toThrow("Failed query");
});
