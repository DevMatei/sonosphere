import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Tx } from "../db/client";

type Query = { sql: string; params: unknown[] };

const state = {
  rows: [] as unknown[][],
  counts: [] as number[],
  reported: 0,
  queries: [] as Query[],
  events: [] as string[],
  calls: [] as unknown[][],
  audits: [] as unknown[],
  removed: null as Record<string, unknown> | null,
  announced: [] as unknown[],
};

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  if (query.startsWith("select count(*) as count")) return { rows: [{ count: state.counts.shift() ?? 0 }] };
  if (query.includes('from "dm_messages"')) return { rows: state.rows };
  if (query.includes('from "reports"')) return { rows: [[state.reported]] };
  if (query.includes("select count(*) from")) return { rows: [[state.counts.shift() ?? 0]] };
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
  closeReportsTx: async (...args: unknown[]) => {
    state.calls.push(["close", ...args]);
    return state.counts.shift() ?? 0;
  },
}));
mock.module("../site/audit", () => ({
  auditTx: async (...args: unknown[]) => {
    state.audits.push(args);
  },
}));
mock.module("../dm/service", () => ({
  removeMessageTx: async (...args: unknown[]) => {
    state.calls.push(["remove", ...args]);
    return state.removed;
  },
  announceRemoved: async (removed: unknown[]) => {
    state.announced.push(removed);
  },
}));

const repo = await import("./messages.repo");

const actor = { id: 1, username: "admin" };
const threadRow = [4, 9, 10, "active", 9, 100, 200, 0, 0, 0, 0, 0, 0, 0, false, false];

beforeEach(() => {
  state.rows = [];
  state.counts = [];
  state.reported = 0;
  state.queries = [];
  state.events = [];
  state.calls = [];
  state.audits = [];
  state.removed = null;
  state.announced = [];
});

test("openFlagCount counts unresolved flags", async () => {
  state.counts = [4];

  expect(await repo.openFlagCount()).toBe(4);
  expect(state.queries[0]!.sql).toContain('from "dm_flags"');
  expect(state.queries[0]!.sql).toContain('"dm_flags"."resolved_at" is null');
});

test("listThreads joins both people and applies user, text and status filters", async () => {
  state.rows = [threadRow];
  state.counts = [1];

  const result = await repo.listThreads({ userId: 9, pattern: "%ali%", status: "active" }, 10, 20);

  expect(result.rows).toEqual([
    {
      id: 4,
      userLo: 9,
      userHi: 10,
      status: "active",
      requesterId: 9,
      createdAt: 100,
      lastAt: 200,
      lastMessageId: 0,
      loRead: 0,
      hiRead: 0,
      loCleared: 0,
      hiCleared: 0,
      loUnread: 0,
      hiUnread: 0,
      loMuted: false,
      hiMuted: false,
    },
  ]);
  expect(result.total).toBe(1);
  const query = state.queries[0]!;
  expect(query.sql).toContain('left join "users" "lo"');
  expect(query.sql).toContain('left join "users" "hi"');
  expect(query.sql).toContain('"dm_threads"."user_lo" =');
  expect(query.sql).toContain("ILIKE");
  expect(query.sql).toContain('"dm_threads"."status" =');
  expect(query.sql).toContain('order by "dm_threads"."last_at" desc');
  expect(query.params).toEqual([9, 9, "%ali%", "%ali%", "active", 10, 20]);
});

test("listThreads without filters skips every where clause", async () => {
  const result = await repo.listThreads({ userId: null, pattern: null, status: null }, 5, 0);

  expect(result).toEqual({ rows: [], total: 0 });
  expect(state.queries[0]!.sql).not.toContain(" where ");
  expect(state.queries[0]!.params).toEqual([5]);
});

test("findThread returns one row or null", async () => {
  state.rows = [threadRow];
  expect(await repo.findThread(4)).toMatchObject({ id: 4, status: "active", lastAt: 200 });

  state.rows = [];
  expect(await repo.findThread(99)).toBeNull();
});

test("threadCountsFor groups messages, deletions and open reports in one query", async () => {
  state.rows = [
    [4, 3, 1, 2],
    [5, 2, 0, 0],
  ];

  expect(await repo.threadCountsFor([4, 5])).toEqual(
    new Map([
      [4, { messages: 3, deleted: 1, reports: 2 }],
      [5, { messages: 2, deleted: 0, reports: 0 }],
    ])
  );

  const query = state.queries[0]!;
  expect(query.sql).toContain('from "dm_messages"');
  expect(query.sql).toContain('"reported"');
  expect(query.sql).toContain("count(*) filter (where");
  expect(query.sql).toContain('group by "dm_messages"."thread_id"');
  expect(await repo.threadCountsFor([])).toEqual(new Map());
});

test("recentRead finds the admin's latest read entry for the thread", async () => {
  state.rows = [[150, "Reported abuse"]];

  expect(await repo.recentRead(1, 4, 100)).toEqual({ createdAt: 150, note: "Reported abuse" });

  const query = state.queries[0]!;
  expect(query.sql).toContain('"audit_log"."actor_id" =');
  expect(query.sql).toContain('"audit_log"."action" =');
  expect(query.sql).toContain('"audit_log"."target_type" =');
  expect(query.sql).toContain('order by "audit_log"."created_at" desc, "audit_log"."id" desc');
  expect(query.params).toEqual([100, 1, "dm.read", "dm_thread", 4, 1]);
});

test("transcript pages backwards and counts open reports per message", async () => {
  state.rows = [
    [30, 9, "hello", 200, null, null, null, 1],
    [29, 10, "old", 100, 150, 10, "moderator", 0],
  ];

  expect(await repo.transcript(4, 100, 51)).toEqual([
    {
      id: 30,
      senderId: 9,
      body: "hello",
      createdAt: 200,
      deletedAt: null,
      deletedBy: null,
      deleter: null,
      reports: 1,
    },
    {
      id: 29,
      senderId: 10,
      body: "old",
      createdAt: 100,
      deletedAt: 150,
      deletedBy: 10,
      deleter: "moderator",
      reports: 0,
    },
  ]);
  const query = state.queries[0]!;
  expect(query.sql).toContain('left join "users" "deleter"');
  expect(query.sql).toContain('"message_reports"');
  expect(query.sql).toContain('"dm_messages"."id" <');
  expect(query.sql).toContain('order by "dm_messages"."id" desc');
  expect(query.params).toEqual(["dm", "open", 4, 100, 51]);
});

test("findMessage joins its thread and returns null when absent", async () => {
  state.rows = [[30, 4, 9, null, 9, 10]];

  expect(await repo.findMessage(30)).toEqual({
    id: 30,
    threadId: 4,
    senderId: 9,
    deletedAt: null,
    userLo: 9,
    userHi: 10,
  });

  state.rows = [];
  expect(await repo.findMessage(99)).toBeNull();
});

test("deleteMessage closes reports, removes the message and announces it", async () => {
  state.counts = [4];
  state.removed = { id: 30, threadId: 4 };

  const closed = await repo.deleteMessage(actor, 30, "abuse", (n) => ({
    action: "dm.delete",
    note: `closed ${n}`,
  }));

  expect(closed).toBe(4);
  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.calls).toEqual([
    ["close", tx, "dm", 30, "content removed", 1, "abuse"],
    ["remove", tx, 30, 1],
  ]);
  expect(state.audits).toEqual([[tx, actor, { action: "dm.delete", note: "closed 4" }]]);
  expect(state.announced).toEqual([[state.removed]]);
});

test("listFlags chooses the open, resolved or all condition and order", async () => {
  state.counts = [1, 2, 3];

  expect(await repo.listFlags("open", 10, 0)).toEqual({ rows: [], total: 1 });
  expect(state.queries[0]!.sql).toContain('"dm_flags"."resolved_at" is null');
  expect(state.queries[0]!.sql).toContain('order by "dm_flags"."created_at" desc');

  expect(await repo.listFlags("resolved", 10, 0)).toEqual({ rows: [], total: 2 });
  expect(state.queries[2]!.sql).toContain('"dm_flags"."resolved_at" is not null');
  expect(state.queries[2]!.sql).toContain('order by "dm_flags"."resolved_at" desc');

  expect(await repo.listFlags("all", 10, 0)).toEqual({ rows: [], total: 3 });
  expect(state.queries[4]!.sql).not.toContain('"dm_flags"."resolved_at" is');
});

test("threadsStartedByDay counts requests since the start of the previous day", async () => {
  state.rows = [[9, 2]];

  const counts = await repo.threadsStartedByDay([9, 10], 1_000_000);
  expect(counts.get(9)).toBe(2);
  expect(state.queries[0]!.params).toEqual([9, 10, 1_000_000 - 86400]);
});

test("findFlag returns the reporter's username or null", async () => {
  state.rows = [[7, 9, "spam", "many links", null, "alice"]];

  expect(await repo.findFlag(7)).toEqual({
    id: 7,
    userId: 9,
    kind: "spam",
    detail: "many links",
    resolvedAt: null,
    username: "alice",
  });

  state.rows = [];
  expect(await repo.findFlag(99)).toBeNull();
});

test("resolving a flag stamps the moderator and time", async () => {
  await repo.resolveFlag(7, 2);

  const query = state.queries[0]!;
  expect(query.sql).toContain('update "dm_flags"');
  expect(query.sql).toContain('"resolved_by" =');
  expect(query.sql).toContain('"id" =');
  expect(query.params[0]).toEqual(expect.any(Number));
  expect(query.params.slice(1)).toEqual([2, 7]);
});
