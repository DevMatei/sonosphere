import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import { sql } from "drizzle-orm";
import type { Tx } from "../db/client";
import type { AuditRow } from "../../shared/admin";

type Query = { sql: string; params: unknown[] };
const AT = 1_700_000_000;
const DAY = 86400;

const state = {
  rows: [] as unknown[][],
  plays: [] as unknown[][],
  logins: [] as unknown[][],
  reportCounts: [] as unknown[][],
  spotify: [] as unknown[][],
  discord: [] as unknown[][],
  lastfm: [] as unknown[][],
  trusted: [] as unknown[][],
  reportRows: [] as unknown[][],
  dmReportRows: [] as unknown[][],
  dmStartedRows: [] as unknown[][],
  dmSentRows: [] as unknown[][],
  sessionRows: [] as unknown[][],
  apiRows: [] as unknown[][],
  counts: [] as number[],
  noteId: 11,
  queries: [] as Query[],
  events: [] as string[],
  calls: [] as unknown[][],
  audits: [] as unknown[][],
  markBans: [] as unknown[],
  unmarkBans: [] as unknown[],
  handOffs: [] as unknown[],
  snapshot: { where: "snapshot where", author: "snapshot author" },
  auditRows: [] as AuditRow[],
};

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  if (query.includes("pg_notify")) return { rows: [] };
  if (query.startsWith("select count(*) as count")) return { rows: [{ count: state.counts.shift() ?? 0 }] };
  if (query.includes(') "page" order by')) return { rows: state.rows };
  if (query.includes('from "user_tracks"') && query.includes('group by "user_tracks"."user_id"')) {
    return { rows: state.plays };
  }
  if (query.includes('from "sessions"') && query.includes('group by "sessions"."user_id"')) {
    return { rows: state.logins };
  }
  if (query.includes('"report_pairs"')) {
    return { rows: state.reportCounts };
  }
  if (query.includes('from "spotify_links"')) return { rows: state.spotify };
  if (query.includes('from "oauth_accounts"')) return { rows: state.discord };
  if (query.includes('from "import_jobs"')) return { rows: state.lastfm };
  if (query.includes('from "user_trust"')) return { rows: state.trusted };
  if (query.includes('from "reports"') && query.includes('inner join "dm_messages"')) {
    return { rows: state.dmReportRows };
  }
  if (query.includes("filter (where") && query.includes('from "dm_threads"')) return { rows: state.dmStartedRows };
  if (query.includes("filter (where") && query.includes('from "dm_messages"')) return { rows: state.dmSentRows };
  if (query.includes('from "reports"')) return { rows: state.reportRows };
  if (query.startsWith('insert into "mod_notes"')) return { rows: [[state.noteId]] };
  if (query.startsWith('delete from "sessions"')) return { rows: state.sessionRows };
  if (query.startsWith('delete from "api_sessions"')) return { rows: state.apiRows };
  if (query.startsWith("delete from")) return { rows: [] };
  if (query.startsWith('update "reports"')) return { rows: [] };
  if (query.startsWith('update "users"')) return { rows: [] };
  return { rows: state.rows };
});

const db = new Proxy(tx, {
  get(target, prop, receiver) {
    if (prop === "transaction") {
      return async <T>(fn: (connection: Tx) => Promise<T>): Promise<T> => {
        state.events.push("begin");
        try {
          const result = await fn(tx as unknown as Tx);
          state.events.push("commit");
          return result;
        } catch (error) {
          state.events.push("rollback");
          throw error;
        }
      };
    }
    const value = Reflect.get(target, prop, receiver);
    return typeof value === "function" ? value.bind(target) : value;
  },
});

mock.module("../db/client", () => ({
  db,
  transact: async <T>(fn: (connection: Tx) => Promise<T>): Promise<T> => {
    state.events.push("begin");
    try {
      const result = await fn(tx as unknown as Tx);
      state.events.push("commit");
      return result;
    } catch (error) {
      state.events.push("rollback");
      throw error;
    }
  },
}));
mock.module("../auth/ips", () => ({
  markBan: async (...args: unknown[]) => {
    state.markBans.push(args);
  },
  unmarkBan: async (...args: unknown[]) => {
    state.unmarkBans.push(args);
  },
}));
mock.module("../util", () => ({
  first: async <T>(rows: PromiseLike<T[]>): Promise<T | null> => (await rows)[0] ?? null,
  now: () => AT,
}));
mock.module("../moderation/repo", () => ({
  snapshotOf: () => state.snapshot,
}));
mock.module("../site/repo", () => ({
  auditRows: async (...args: unknown[]) => {
    state.calls.push(["auditRows", ...args]);
    return state.auditRows;
  },
}));
mock.module("../site/audit", () => ({
  auditTx: async (...args: unknown[]) => {
    state.audits.push(args);
  },
}));
mock.module("../dm/groups.repo", () => ({
  handOffGroupsTx: async (...args: unknown[]) => {
    state.handOffs.push(args);
  },
}));
mock.module("../trust/repo", () => ({
  probationFor: () => sql`false`,
  probationSql: sql`false`,
}));

const repo = await import("./users.repo");

const alice = {
  id: 9,
  username: "alice",
  realname: "Alice",
  email: "alice@example.com",
  isAdmin: false,
  role: "user",
  banned: false,
  suspended: false,
  dmMuted: false,
  dmPolicy: "requests",
} as never;
const actor = { id: 1, username: "admin" };
const listUser = [9, "alice", "Alice", null, null, false, 100, false, "user", false, false, true, null, null, null];

beforeEach(() => {
  state.rows = [];
  state.plays = [];
  state.logins = [];
  state.reportCounts = [];
  state.spotify = [];
  state.discord = [];
  state.lastfm = [];
  state.trusted = [];
  state.reportRows = [];
  state.dmReportRows = [];
  state.sessionRows = [];
  state.apiRows = [];
  state.counts = [];
  state.noteId = 11;
  state.queries = [];
  state.events = [];
  state.calls = [];
  state.audits = [];
  state.markBans = [];
  state.unmarkBans = [];
  state.handOffs = [];
  state.snapshot = { where: "snapshot where", author: "snapshot author" };
  state.auditRows = [];
});

test("listUsers maps rows, applies the filter and caches summary values", async () => {
  const row = [9, "alice", "Alice", null, null, true, 100, false, "user", false, false, true, "sans", "rose", null];
  state.rows = [[...row, "alice", 1, null]];
  state.plays = [[9, 4]];
  state.logins = [[9, 42]];
  state.reportCounts = [[9, 2]];
  state.spotify = [[9]];

  const result = await repo.listUsers({
    filter: "staff",
    sort: "username",
    ascending: true,
    pattern: "%ali%",
    searchEmail: false,
    limit: 10,
    offset: 20,
  });

  expect(result.total).toBe(1);
  expect(result.rows[0]).toMatchObject({
    id: 9,
    username: "alice",
    realname: "Alice",
    email: null,
    unconfirmed: true,
    role: "user",
    scrobbles: 4,
    openReports: 2,
    lastLogin: 42,
    links: ["spotify"],
  });
  const query = state.queries[0]!;
  expect(query.sql).toContain('from (select "id"');
  expect(query.sql).toContain(') "page"');
  expect(query.sql).toContain("access_user_permissions");
  expect(query.sql).toContain('"users"."username_norm" ILIKE');
  expect(query.sql).not.toContain('"users"."email" ILIKE');
  expect(query.params).toContain("%ali%");
  expect(query.params).toContain(10);
  expect(query.params).toContain(20);
});

test("listUsers can search email addresses for admins", async () => {
  await repo.listUsers({
    filter: "all",
    sort: "registered",
    ascending: false,
    pattern: "%example%",
    searchEmail: true,
    limit: 5,
    offset: 0,
  });

  const query = state.queries[0]!;
  expect(query.sql).toContain('"users"."email" ILIKE');
  expect(query.sql).toContain("order by");
});

test.each([
  {
    sort: "scrobbles",
    aggregate: "user_plays",
    source: "user_tracks",
    sortValue: "14",
    metric: "scrobbles",
    value: 14,
  },
  {
    sort: "reports",
    aggregate: "user_reports",
    source: "report_pairs",
    sortValue: "0",
    metric: "openReports",
    value: 0,
  },
  { sort: "login", aggregate: "user_logins", source: "sessions", sortValue: null, metric: "lastLogin", value: null },
] as const)("listUsers reuses the joined aggregate when sorting by $sort", async (example) => {
  const { sort, aggregate, source, sortValue, metric, value } = example;
  state.rows = [[...listUser, sortValue, 12, sort === "reports" ? "0" : null]];

  const result = await repo.listUsers({
    filter: "all",
    sort,
    ascending: false,
    pattern: "%ali%",
    searchEmail: false,
    limit: 5,
    offset: 10,
  });

  expect(result.total).toBe(12);
  expect(result.rows[0]![metric]).toBe(value);
  const [page, ...details] = state.queries;
  expect(page!.sql).toContain(`"${aggregate}" on`);
  expect(page!.sql).toContain('order by "sort_value" desc, "users"."id" desc limit');
  expect(page!.sql).toEndWith('order by "sort_value" desc, "page"."id" desc');
  expect(page!.params.slice(-3)).toEqual(["%ali%", 5, 10]);
  expect(details.some(({ sql }) => sql.includes(`"${source}"`))).toBe(false);
});

test("listUsers filters and counts reported accounts with the same aggregate", async () => {
  state.rows = [[...listUser, "14", 1, "2"]];

  const result = await repo.listUsers({
    filter: "reported",
    sort: "scrobbles",
    ascending: true,
    pattern: null,
    searchEmail: false,
    limit: 5,
    offset: 0,
  });

  expect(result.rows[0]!.openReports).toBe(2);
  expect(result.rows[0]!.scrobbles).toBe(14);
  const [page, ...details] = state.queries;
  expect(page!.sql).toContain("inner join (select");
  expect(page!.sql).toContain('"user_reports" on');
  expect(page!.sql).toContain('coalesce("report_count", 0)');
  expect(page!.sql).toContain('coalesce("play_count", 0)');
  expect(page!.sql).toContain(" union ");
  expect(page!.sql).not.toContain("exists");
  expect(page!.params.filter((param) => param === "open")).toHaveLength(2);
  expect(details.some(({ sql }) => sql.includes('"reports"'))).toBe(false);
});

test("contentCounts returns scrobbles, shouts and journals", async () => {
  state.rows = [[4, 2, 1]];

  expect(await repo.contentCounts(9)).toEqual({ scrobbles: 4, shouts: 2, journals: 1 });

  const query = state.queries[0]!;
  expect(query.sql).toContain("COALESCE(SUM");
  expect(query.sql).toContain('from "shouts"');
  expect(query.sql).toContain('from "journals"');
  expect(query.params).toEqual([9, 9, 9]);
});

test("userSummary reads every count and uses the list cache when it is fresh", async () => {
  state.rows = [[...listUser, 100, 1, null]];
  state.plays = [[9, 4]];
  state.logins = [[9, 42]];
  state.reportCounts = [[9, 0]];
  await repo.listUsers({
    filter: "all",
    sort: "registered",
    ascending: false,
    pattern: null,
    searchEmail: false,
    limit: 10,
    offset: 0,
  });

  state.queries = [];
  state.rows = [[4, 2, 1, 3, 1, 2, 5, 6, 7, 8, 9, 10, 42]];
  const summary = await repo.userSummary(9);

  expect(summary).toEqual({
    counts: {
      scrobbles: 4,
      shouts: 2,
      journals: 1,
      loved: 3,
      wikiEdits: 1,
      playlists: 2,
      tags: 5,
      followers: 6,
      following: 7,
      blockedBy: 8,
      sessions: 9,
      apiSessions: 10,
    },
    lastLogin: 42,
  });
  expect(state.queries[0]!.sql).not.toContain("SUM(");
  expect(state.queries[0]!.params).toContain(9);
});

test("userSummary is cached briefly", async () => {
  state.rows = [[4, 2, 1, 3, 1, 2, 5, 6, 7, 8, 9, 10, 42]];
  const first = await repo.userSummary(9);
  state.queries = [];
  expect(await repo.userSummary(9)).toEqual(first);
  expect(state.queries).toHaveLength(0);
});

test("userSummary computes the play count when the cache has nothing", async () => {
  state.rows = [[7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, null]];

  const summary = await repo.userSummary(50);

  expect(summary.counts.scrobbles).toBe(7);
  expect(summary.lastLogin).toBeNull();
  expect(state.queries[0]!.sql).toContain("SUM(");
});

test("lastScrobbleOf returns the newest play or null", async () => {
  state.rows = [[150]];
  expect(await repo.lastScrobbleOf(9)).toBe(150);

  state.rows = [[null]];
  expect(await repo.lastScrobbleOf(9)).toBeNull();
});

test("report lists map snapshots and the profile name", async () => {
  state.reportRows = [[1, "user", "spam", "open", "", 100, "reporter", null, "{}", "alice"]];

  expect(await repo.reportsAgainst(alice)).toEqual([
    {
      id: 1,
      type: "user",
      reason: "spam",
      status: "open",
      outcome: "",
      createdAt: 100,
      reporter: "reporter",
      resolver: null,
      where: "snapshot where",
      author: "alice",
    },
  ]);
  const query = state.queries[0]!;
  expect(query.sql).toContain('"reports"."target_type" =');
  expect(query.sql).toContain("snapshot");
  expect(query.sql).toContain("limit");

  state.reportRows = [[2, "shout", "abuse", "closed", "dismissed", 90, null, "moderator", "{}", null]];
  expect(await repo.reportsBy(9)).toEqual([
    {
      id: 2,
      type: "shout",
      reason: "abuse",
      status: "closed",
      outcome: "dismissed",
      createdAt: 90,
      reporter: null,
      resolver: "moderator",
      where: "snapshot where",
      author: "snapshot author",
    },
  ]);
});

test("recent shouts are newest first and capped by the limit", async () => {
  state.rows = [[5, "hello", "user", 9, 300]];

  expect(await repo.recentShouts(9, 5)).toEqual([
    { id: 5, body: "hello", targetType: "user", targetId: 9, createdAt: 300 },
  ]);
  expect(state.queries[0]!.sql).toContain('"shouts"."author_id" =');
  expect(state.queries[0]!.sql).toContain('order by "shouts"."created_at" desc');
  expect(state.queries[0]!.params).toEqual([9, 5]);
});

test("userHistory passes the account, profile and thread conditions to auditRows", async () => {
  const audit: AuditRow = {
    id: 1,
    actor: "admin",
    action: "user.suspend",
    targetType: "user",
    targetId: 9,
    label: "alice",
    subject: "alice",
    note: "",
    data: {},
    createdAt: 100,
  };
  state.auditRows = [audit];

  expect(await repo.userHistory(9, 50)).toEqual([audit]);
  expect(state.calls[0]![1]).toBeTruthy();
  expect(state.calls[0]!.slice(2)).toEqual([50, 0]);
});

test("dmActivity reports counts, limits and open reports", async () => {
  state.dmReportRows = [[2]];
  state.dmStartedRows = [[1, 2]];
  state.dmSentRows = [[4, 3]];
  state.counts = [5, 0];

  expect(await repo.dmActivity(alice, AT)).toEqual({
    muted: false,
    policy: "requests",
    threads: 5,
    startedDay: 1,
    startedWeek: 2,
    sent: 4,
    sentWeek: 3,
    openFlags: 0,
    openReports: 2,
  });
  const started = state.queries.find((query) => query.sql.includes('"dm_threads"."created_at"'));
  expect(started!.params).toEqual([AT - DAY, 9, AT - 7 * DAY]);
  expect(state.queries).toHaveLength(5);
});

test("notes are listed, inserted, found and deleted", async () => {
  state.rows = [[1, "watch", 100, "admin"]];
  expect(await repo.notesOn(9)).toEqual([{ id: 1, body: "watch", createdAt: 100, author: "admin" }]);
  expect(state.queries[0]!.sql).toContain('left join "users"');
  expect(state.queries[0]!.sql).toContain('order by "mod_notes"."created_at" desc');

  expect(await repo.addNote(9, 1, "watch")).toBe(11);
  const insert = state.queries[1]!;
  expect(insert.sql).toContain('insert into "mod_notes"');
  expect(insert.params).toEqual([9, 1, "watch", AT]);

  state.rows = [[7, 9, 1, "watch", "alice"]];
  expect(await repo.findNote(7)).toEqual({
    id: 7,
    userId: 9,
    authorId: 1,
    body: "watch",
    username: "alice",
  });

  await repo.deleteNote(7);
  expect(state.queries[state.queries.length - 1]!.params).toEqual([7]);
});

test("setVerified confirms the address and drops pending verification tokens", async () => {
  await repo.setVerified(9, 1234);

  const update = state.queries.find((query) => query.sql.startsWith('update "users"'))!;
  expect(update.params).toEqual([1234, 9]);
  const remove = state.queries.find((query) => query.sql.startsWith('delete from "email_tokens"'))!;
  expect(remove.params).toEqual([9, "verify"]);
});

test("suspension and dm muting update only the target account", async () => {
  await repo.setSuspended(9, true);
  expect(state.queries[0]!.sql).toContain('update "users"');
  expect(state.queries[0]!.params).toEqual([true, 9]);

  await repo.setDmMuted(9, false);
  const muted = state.queries.filter((query) => query.sql.includes('update "users"'));
  expect(muted.at(-1)!.params).toEqual([false, 9]);
});

test("banning marks the address, ends sessions and records the audit entry", async () => {
  const entry = { action: "user.ban", targetId: 9 };

  await repo.setBanned(actor, 9, true, "spam", entry);

  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.markBans).toHaveLength(1);
  expect(state.queries.some((query) => query.sql.includes('update "users"'))).toBe(true);
  expect(state.queries.some((query) => query.sql.includes('delete from "sessions"'))).toBe(true);
  expect(state.queries.some((query) => query.sql.includes('delete from "api_tokens"'))).toBe(true);
  expect(state.queries.some((query) => query.sql.includes('delete from "now_playing"'))).toBe(true);
  expect(state.audits).toEqual([[tx, actor, entry]]);
});

test("unbanning clears the flags, unmarks the address and audits", async () => {
  const entry = { action: "user.unban", targetId: 9 };

  await repo.setBanned(actor, 9, false, "", entry);

  expect(state.unmarkBans).toHaveLength(1);
  const update = state.queries[0]!;
  expect(update.params).toEqual([false, null, "", 9]);
  expect(state.audits).toEqual([[tx, actor, entry]]);
});

test("revokeSessions deletes site and api sessions and counts them", async () => {
  state.sessionRows = [["a"], ["b"]];
  state.apiRows = [["c"]];

  expect(await repo.revokeSessions(9)).toBe(3);
  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.queries.some((query) => query.sql.startsWith('delete from "sessions"'))).toBe(true);
  expect(state.queries.some((query) => query.sql.startsWith('delete from "api_sessions"'))).toBe(true);
  expect(state.queries.some((query) => query.sql.startsWith('delete from "api_tokens"'))).toBe(true);
});

test("deleting an account closes reports, removes profile content and hands off groups", async () => {
  const entry = { action: "user.delete", targetId: 9 };

  await repo.deleteAccount(actor, alice, entry);

  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.queries.some((query) => query.sql.startsWith('update "reports"'))).toBe(true);
  expect(state.queries.some((query) => query.sql.includes('delete from "shouts"'))).toBe(true);
  expect(state.queries.some((query) => query.sql.includes('delete from "mod_notes"'))).toBe(true);
  expect(state.handOffs).toEqual([[tx, 9]]);
  expect(state.queries.some((query) => query.sql.startsWith('delete from "users"'))).toBe(true);
  expect(state.audits).toEqual([[tx, actor, entry]]);
});
