import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Tx } from "../db/client";

type Query = { sql: string; params: unknown[] };
type Call = { fn: string; args: unknown[] };

const state = {
  rows: [] as unknown[][],
  queries: [] as Query[],
  events: [] as string[],
  calls: [] as Call[],
  audits: [] as unknown[],
  closed: 3,
};

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  return { rows: state.rows };
});

mock.module("../db/client", () => ({
  db: tx,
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
mock.module("../moderation/repo", () => ({
  removeContentTx: async (...args: unknown[]) => {
    state.calls.push({ fn: "removeContentTx", args });
  },
  closeReportsTx: async (...args: unknown[]) => {
    state.calls.push({ fn: "closeReportsTx", args });
    return state.closed;
  },
}));
mock.module("../site/audit", () => ({
  auditTx: async (...args: unknown[]) => {
    state.audits.push(args);
  },
}));

const repo = await import("./content.repo");

const actor = { id: 1, username: "admin" };

beforeEach(() => {
  state.rows = [];
  state.queries = [];
  state.events = [];
  state.calls = [];
  state.audits = [];
  state.closed = 3;
});

test("shouts are paged newest first with author and report counts", async () => {
  await repo.shoutRows({ author: "Alice", term: "hello" }, { limit: 10, offset: 20 });

  expect(state.queries).toHaveLength(1);
  const query = state.queries[0]!;
  expect(query.sql).toContain('with "content_page"');
  expect(query.sql).toContain('from "shouts"');
  expect(query.sql).toContain('inner join "users"');
  expect(query.sql).toContain('"users"."username_norm" =');
  expect(query.sql).toContain('"shouts"."body" LIKE');
  expect(query.sql).toContain('"open_reports"');
  expect(query.sql).toContain('order by "content_page"."created_at" desc');
  expect(query.params).toEqual(["alice", "%hello%", 10, 20, "shout"]);
});

test("shout counts use the same filters without paging", async () => {
  state.rows = [[4]];

  expect(await repo.shoutCount({ author: "", term: "spam" })).toBe(4);

  const query = state.queries[0]!;
  expect(query.sql).toContain("select count(*)");
  expect(query.sql).toContain('inner join "users"');
  expect(query.sql).toContain('"shouts"."body" LIKE');
  expect(query.params).toEqual(["%spam%"]);
});

test("journals count comments and open reports", async () => {
  await repo.journalRows({ author: "", term: "" }, { limit: 5, offset: 0 });

  const query = state.queries[0]!;
  expect(query.sql).toContain('"journal_comments"');
  expect(query.sql).toContain('"open_reports"');
  expect(query.sql).toContain('"shouts"."target_type" =');
  expect(query.sql).toContain('"reports"."status" =');
  expect(query.params).toEqual([5, "journal", "journal"]);
});

test("journal counts return zero when there are no rows", async () => {
  expect(await repo.journalCount({ author: "", term: "" })).toBe(0);
  expect(state.queries[0]!.sql).toContain('from "journals"');
});

test("wiki rows use a lateral latest-version join and expose lock state", async () => {
  await repo.wikiRows({ author: "Alice", term: "word", locked: true }, { limit: 25, offset: 0 }, 280);

  const query = state.queries[0]!;
  expect(query.sql).toContain("inner join lateral");
  expect(query.sql).toContain('"wiki_page_latest"');
  expect(query.sql).toContain('left join "wiki_locks"');
  expect(query.sql).toContain('"wiki_locks"."item_id" is not null');
  expect(query.sql).toContain("left(");
  expect(query.params).toContain("alice");
  expect(query.params).toContain("%word%");
  expect(query.params).toContain(281);
});

test("wiki counts apply the author, term and locked filters", async () => {
  state.rows = [[2]];

  expect(await repo.wikiCount({ author: "", term: "spam", locked: true })).toBe(2);

  const query = state.queries[0]!;
  expect(query.sql).toContain('left join "users"');
  expect(query.sql).toContain('left join "wiki_locks"');
  expect(query.sql).toContain('"wiki_locks"."item_id" is not null');
  expect(query.params).toEqual(["%spam%"]);
});

test("removing content deletes it, closes reports and audits in one transaction", async () => {
  const entry = (closed: number) => ({ action: "shout.delete", note: `closed ${closed}` });

  await repo.removeContent("shout", 12, actor, "abuse", entry);

  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.calls).toEqual([
    { fn: "removeContentTx", args: [tx, "shout", 12, 1] },
    { fn: "closeReportsTx", args: [tx, "shout", 12, "content removed", 1, "abuse"] },
  ]);
  expect(state.audits).toEqual([[tx, actor, { action: "shout.delete", note: "closed 3" }]]);
});

test("a failed removal rolls the transaction back", async () => {
  mock.module("../moderation/repo", () => ({
    removeContentTx: async () => {
      throw new Error("delete failed");
    },
    closeReportsTx: async () => 0,
  }));

  await expect(repo.removeContent("shout", 12, actor, "abuse", () => ({ action: "x" }))).rejects.toThrow(
    "delete failed"
  );
  expect(state.events).toEqual(["begin", "rollback"]);
});

test("wiki types are limited to the four catalogue tables", () => {
  for (const type of ["artist", "album", "track", "tag"]) expect(repo.isWikiType(type)).toBe(true);
  for (const type of ["shout", "journal", "user", ""]) expect(repo.isWikiType(type)).toBe(false);
});

test("wiki item existence checks the matching table", async () => {
  state.rows = [[1]];
  expect(await repo.wikiItemExists("album", 4)).toBe(true);
  expect(state.queries[0]!.sql).toContain('from "albums"');
  expect(state.queries[0]!.params).toEqual([4, 1]);

  state.rows = [];
  expect(await repo.wikiItemExists("tag", 9)).toBe(false);
});

test("wiki versions are newest first and include the author name", async () => {
  state.rows = [
    [11, 3, "Third", 300, "alice"],
    [10, 2, "Second", 200, null],
  ];

  expect(await repo.wikiVersions("artist", 7)).toEqual([
    { id: 11, version: 3, content: "Third", createdAt: 300, author: "alice" },
    { id: 10, version: 2, content: "Second", createdAt: 200, author: null },
  ]);
  expect(state.queries[0]!.sql).toContain('"wikis"."version" desc');
});

test("a missing wiki revision is null", async () => {
  expect(await repo.wikiRevision(99)).toBeNull();
  expect(state.queries[0]!.params).toEqual([99, 1]);
});

test("the top version falls back to zero when the item has no history", async () => {
  state.rows = [[6]];
  expect(await repo.topVersion("artist", 7)).toBe(6);

  state.rows = [[null]];
  expect(await repo.topVersion("artist", 7)).toBe(0);
});

test("locking a wiki takes the edit lock before upserting the row", async () => {
  await repo.lockWiki("artist", 7, 2, "Edit war");

  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.queries).toHaveLength(2);
  expect(state.queries[0]!.sql).toContain("pg_advisory_xact_lock(727003");
  expect(state.queries[0]!.params).toEqual(["artist", 7]);
  expect(state.queries[1]!.sql).toContain('insert into "wiki_locks"');
  expect(state.queries[1]!.sql).toContain("on conflict");
  expect(state.queries[1]!.params.slice(0, 4)).toEqual(["artist", 7, 2, "Edit war"]);
});

test("unlocking a wiki deletes only that item's lock", async () => {
  await repo.unlockWiki("album", 4);

  expect(state.queries[0]!.sql).toContain('delete from "wiki_locks"');
  expect(state.queries[0]!.params).toEqual(["album", 4]);
});

test("the lock list joins the moderator name and orders newest first", async () => {
  state.rows = [["artist", 7, "moderator", "Edit war", 100]];

  expect(await repo.lockRows()).toEqual([{ type: "artist", id: 7, by: "moderator", reason: "Edit war", at: 100 }]);
  expect(state.queries[0]!.sql).toContain('left join "users"');
  expect(state.queries[0]!.sql).toContain('order by "wiki_locks"."created_at" desc');
});
