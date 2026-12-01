import { beforeEach, expect, mock, test } from "bun:test";
import { getTableColumns, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { PgColumn } from "drizzle-orm/pg-core";
import { userTrust, users } from "../db/schema";

type Query = { sql: string; params: unknown[] };

const state = {
  rows: [] as unknown[][],
  queries: [] as Query[],
};

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  return { rows: state.rows.shift() ?? [] };
});

mock.module("../db/client", () => ({
  db: tx,
  retrySql: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
}));

const repo = await import("./repo");

const blank = (column: PgColumn) => {
  if (column.dataType === "boolean") return false;
  if (column.dataType === "number") return 0;
  return "";
};

const valuesOf = (table: Parameters<typeof getTableColumns>[0], overrides: Record<string, unknown> = {}) =>
  Object.entries(getTableColumns(table)).map(([name, column]) => overrides[name] ?? blank(column));

const user = (overrides: Record<string, unknown> = {}) =>
  valuesOf(users, {
    id: 7,
    username: "member",
    registeredAt: 1_000,
    isAdmin: false,
    banned: false,
    ...overrides,
  });

beforeEach(() => {
  state.rows = [];
  state.queries = [];
});

test("trustOf reads one row for the user", async () => {
  state.rows = [
    [
      [
        ...valuesOf(userTrust, {
          userId: 7,
          score: 44,
          checkedAt: 900,
          clearedAt: 950,
          clearedBy: 1,
          held: false,
        }),
      ],
    ],
  ];

  expect(await repo.trustOf(7)).toEqual({
    userId: 7,
    score: 44,
    checkedAt: 900,
    clearedAt: 950,
    clearedBy: 1,
    held: false,
  });
  expect(state.queries[0]!.sql).toContain('from "user_trust"');
  expect(state.queries[0]!.sql).toContain("limit");
  expect(state.queries[0]!.params).toEqual([7, 1]);
});

test("trustOf returns null without a row", async () => {
  expect(await repo.trustOf(9)).toBeNull();
});

test("signalsFor returns an empty list without querying for an empty batch", async () => {
  expect(await repo.signalsFor([])).toEqual([]);
  expect(state.queries).toEqual([]);
});

test("signalsFor scores every candidate in one query", async () => {
  const signals = {
    userId: 7,
    listeningDays: 3,
    trustedFollowers: 2,
    acceptedRequests: 1,
    reachedOut: 4,
    loved: 5,
    declined: 0,
    blockedBy: 1,
    reported: 2,
    flagged: 0,
  };
  state.rows = [[signals]];

  expect(await repo.signalsFor([{ id: 7, registeredAt: 100 } as never, { id: 8, registeredAt: 200 } as never])).toEqual(
    [signals]
  );

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain("candidate.id");
  expect(query!.sql).toContain('COALESCE(listening_days.total, 0) AS "listeningDays"');
  expect(query!.sql).toContain('COALESCE(trusted_followers.total, 0) AS "trustedFollowers"');
  expect(query!.sql).toContain('"acceptedRequests"');
  expect(query!.sql).toContain('"reachedOut"');
  expect(query!.sql).toContain("COALESCE(loves.total, 0) AS loved");
  expect(query!.sql).toContain('COALESCE(incoming_blocks.total, 0) AS "blockedBy"');
  expect(query!.sql).toContain("COALESCE(incoming_reports.total, 0) AS reported");
  expect(query!.sql).toContain("COALESCE(flags.total, 0) AS flagged");
  expect(query!.sql).toContain('LEAST(COUNT(DISTINCT "scrobbles"."played_at" / 86400), $5)');
  expect(query!.sql).toContain('AND "scrobbles"."played_at" >= candidate.registered_at');
  expect(query!.sql).toContain("UNION ALL");
  expect(query!.sql).toContain("CROSS JOIN LATERAL");
  expect(query!.sql).toContain("source");
  expect(query!.sql).toContain("'import'");
  expect(query!.params).toEqual([7, 100, 8, 200, repo.LISTENING_DAYS]);
});

test("signals reads the row for one user", async () => {
  const row = {
    userId: 7,
    listeningDays: 1,
    trustedFollowers: 0,
    acceptedRequests: 0,
    reachedOut: 0,
    loved: 0,
    declined: 0,
    blockedBy: 0,
    reported: 0,
    flagged: 0,
  };
  state.rows = [[row]];

  expect(await repo.signals({ id: 7, registeredAt: 100 } as never)).toEqual(row);
});

test("probationDue selects old, unheld accounts least recently checked", async () => {
  state.rows = [[user({ id: 7, registeredAt: 500 }), user({ id: 8, registeredAt: 600 })]];

  expect(await repo.probationDue(900, 50)).toEqual([
    expect.objectContaining({ id: 7, registeredAt: 500 }),
    expect.objectContaining({ id: 8, registeredAt: 600 }),
  ]);

  const [query] = state.queries;
  const [unchecked, checked] = query!.sql.split(" union all ");
  expect(unchecked).toContain('from "users" left join "user_trust"');
  expect(unchecked).toContain('"user_trust"."checked_at" is null');
  expect(unchecked).toContain('("user_trust"."held" is null or not "user_trust"."held")');
  expect(unchecked).toMatch(/order by "users"\."id" asc limit \$\d+/);
  expect(checked).toContain('from "user_trust" inner join "users"');
  expect(checked).toContain('"user_trust"."checked_at" is not null');
  expect(checked).toContain('and not "user_trust"."held"');
  expect(checked).toMatch(/order by "user_trust"\."checked_at" asc, "user_trust"\."user_id" asc limit \$\d+/);
  for (const branch of [unchecked, checked]) {
    expect(branch).toContain('"user_trust"."cleared_at" is null');
    expect(branch).toContain("access_user_permissions");
    expect(branch).toContain('"users"."banned" =');
    expect(branch).toContain('"users"."registered_at" <=');
  }
  expect(checked).toMatch(/order by "candidates"\."checked_at" ASC NULLS FIRST, "candidates"\."id" asc limit \$\d+/);
  expect(query!.params).toEqual([
    "staff.access",
    "staff.access",
    "staff.access",
    false,
    900,
    50,
    "staff.access",
    "staff.access",
    "staff.access",
    false,
    900,
    50,
    50,
  ]);
});

test("probationDue maps no rows to an empty list", async () => {
  expect(await repo.probationDue(900, 50)).toEqual([]);
});

test("saveTrust upserts the fields it was given", async () => {
  await repo.saveTrust(7, { clearedAt: null, clearedBy: null, held: true });

  const [query] = state.queries;
  expect(query!.sql).toContain('insert into "user_trust"');
  expect(query!.sql).toContain('on conflict ("user_id") do update set');
  expect(query!.sql).toContain('"held" =');
  expect(query!.params).toEqual([7, null, null, true, null, null, true]);
});

test("reviewTrust records scores and clears accounts that reached the threshold", async () => {
  await repo.reviewTrust(
    [
      { userId: 8, score: 10 },
      { userId: 7, score: 50 },
    ],
    1_000,
    40
  );

  const [query] = state.queries;
  expect(query!.sql).toContain('insert into "user_trust"');
  expect(query!.sql).toContain('on conflict ("user_id") do update set');
  expect(query!.sql).toContain('"held"');
  expect(query!.sql).toContain("COALESCE");
  expect(query!.sql.toLowerCase()).toContain('"checked_at" is null');
  expect(query!.params).toEqual([7, 50, 1_000, 1_000, 8, 10, 1_000, null, 1_000]);
});

test("reviewTrust does nothing for an empty review", async () => {
  await repo.reviewTrust([], 1_000, 40);

  expect(state.queries).toEqual([]);
});

test("probationSql excludes staff and cleared or held accounts", () => {
  const query = tx.select({ id: users.id }).from(users).where(repo.probationSql).toSQL();

  expect(query.sql).toContain("NOT ");
  expect(query.sql).toContain("access_user_permissions");
  expect(query.sql.toLowerCase()).toContain('from "user_trust"');
  expect(query.sql).toContain('"user_trust"."held"');
  expect(query.sql).toContain('"user_trust"."cleared_at" IS NOT NULL');
});

test("probationFor accepts raw SQL for the staff check and the user id", () => {
  const query = tx.select({ id: users.id }).from(users).where(repo.probationFor(sql`false`, sql`42`)).toSQL();

  expect(query.sql).toContain("NOT false");
  expect(query.sql).toContain("42");
});
