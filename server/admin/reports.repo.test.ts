import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Tx } from "../db/client";

type Query = { sql: string; params: unknown[] };
const AT = 1_700_000_000;

const state = {
  rows: [] as unknown[][],
  reportRows: [] as unknown[][],
  selectedRows: [] as unknown[][],
  lockedRows: [] as unknown[][],
  userRows: [] as unknown[][],
  updatedRows: [] as unknown[][],
  messageRows: [] as unknown[][],
  groupMessageRows: [] as unknown[][],
  otherRows: [] as unknown[][],
  counts: [] as number[],
  queries: [] as Query[],
  events: [] as string[],
  calls: [] as unknown[][],
  audits: [] as unknown[][],
  manyAudits: [] as unknown[][],
  announced: [] as unknown[],
  target: null as Record<string, unknown> | null,
  snapshot: { where: "snapshot where", author: "snapshot author" },
  removed: null as Record<string, unknown> | null,
  closed: 0,
  canAct: [] as unknown[][],
  canActError: null as Error | null,
};

const reportRow = (id: number) => [
  id,
  5,
  "shout",
  12,
  "spam",
  "detail",
  "open",
  "",
  "{}",
  null,
  null,
  100,
  "",
  "reporter",
  null,
];

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  if (query.includes("pg_notify")) return { rows: [] };
  if (query.startsWith("select count(*) as count")) return { rows: [{ count: state.counts.shift() ?? 0 }] };
  if (query.startsWith('update "reports"')) return { rows: state.updatedRows };
  if (query.includes('from "users"')) return { rows: state.userRows };
  if (query.includes("for update")) return { rows: state.lockedRows };
  if (query.includes('"reports"."id" in')) return { rows: state.selectedRows };
  if (query.includes('from "dm_messages"')) return { rows: state.messageRows };
  if (query.includes('from "dm_group_messages"')) return { rows: state.groupMessageRows };
  if (query.includes('group by "reports"."target_type", "reports"."target_id"')) {
    return { rows: state.otherRows };
  }
  if (query.includes('from "reports"')) return { rows: state.reportRows };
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
  transactRetry: async <T>(fn: (connection: Tx) => Promise<T>): Promise<T> => {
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
mock.module("../http", () => ({
  fail: (status: number, key: string) => {
    throw Object.assign(new Error(key), { status, key });
  },
  bad: (key: string, params?: unknown) => {
    throw Object.assign(new Error(key), { key, params });
  },
  missing: (key: string) => {
    throw Object.assign(new Error(key), { key });
  },
}));
mock.module("../util", () => ({
  first: async <T>(rows: PromiseLike<T[]>): Promise<T | null> => (await rows)[0] ?? null,
  now: () => AT,
}));
mock.module("./common", () => ({
  checkCanAct: (...args: unknown[]) => {
    state.canAct.push(args);
    if (state.canActError) throw state.canActError;
  },
}));
mock.module("../moderation/repo", () => ({
  reportTargetKey: ({ targetType, targetId }: { targetType: string; targetId: number }) => `${targetType}:${targetId}`,
  reportTargets: async (targets: Iterable<{ targetType: string; targetId: number }>, conn: unknown) => {
    const rows = [...targets];
    state.calls.push(["targets", conn, rows.map(({ targetType, targetId }) => [targetType, targetId])]);
    return {
      live: new Map(rows.map(({ targetType, targetId }) => [`${targetType}:${targetId}`, state.target])),
      authors: new Map(),
    };
  },
  reportTargetTx: async (...args: unknown[]) => {
    state.calls.push(["target", ...args]);
    return state.target;
  },
  closeReportsTx: async (...args: unknown[]) => {
    state.calls.push(["close", ...args]);
    return state.closed;
  },
  removeContentTx: async (...args: unknown[]) => {
    state.calls.push(["remove", ...args]);
    return state.removed;
  },
  snapshotOf: () => state.snapshot,
}));
mock.module("../site/audit", () => ({
  auditTx: async (...args: unknown[]) => {
    state.audits.push(args);
  },
  auditManyTx: async (...args: unknown[]) => {
    state.manyAudits.push(args as unknown[]);
  },
}));
mock.module("../dm/service", () => ({
  announceRemoved: async (removed: unknown[]) => {
    state.announced.push(removed);
  },
}));

const repo = await import("./reports.repo");

const me = { id: 1, username: "admin" } as import("../users/repo").User;

test("the timeline combines report history and scoped audits in stable chronological order", async () => {
  const report = [100, "reporter", "spam", "buy things", 110, "moderator", "content removed", "confirmed spam"];
  state.reportRows = [
    [...report, 1, 105, "shout.delete", "moderator", "reason"],
    [...report, 2, 110, "report.remove", "moderator", "confirmed spam"],
  ];
  expect(await repo.reportTimeline(20, true)).toEqual([
    { kind: "opened", at: 100, actor: "reporter", reason: "spam", note: "buy things" },
    { kind: "audit", id: 1, at: 105, actor: "moderator", action: "shout.delete", note: "reason" },
    { kind: "audit", id: 2, at: 110, actor: "moderator", action: "report.remove", note: "confirmed spam" },
    { kind: "closed", at: 110, actor: "moderator", outcome: "content removed", note: "confirmed spam" },
  ]);
  const query = state.queries[0]!.sql;
  expect(query).toContain('"audit_log"."target_type" = "reports"."target_type"');
  expect(query).toContain('"audit_log"."target_id" = "reports"."target_id"');
  expect(query).toContain('order by "audit_log"."created_at", "audit_log"."id"');

  state.reportRows = [[...report, null, null, null, null, null]];
  const events = await repo.reportTimeline(20, false);
  expect(events?.map((event) => event.kind)).toEqual(["opened", "closed"]);
  expect(state.queries[1]!.sql).toContain('left join "audit_log" on false');
});

beforeEach(() => {
  state.rows = [];
  state.reportRows = [];
  state.selectedRows = [];
  state.lockedRows = [];
  state.userRows = [];
  state.updatedRows = [];
  state.messageRows = [];
  state.groupMessageRows = [];
  state.otherRows = [];
  state.counts = [];
  state.queries = [];
  state.events = [];
  state.calls = [];
  state.audits = [];
  state.manyAudits = [];
  state.announced = [];
  state.target = null;
  state.snapshot = { where: "snapshot where", author: "snapshot author" };
  state.removed = null;
  state.closed = 0;
  state.canAct = [];
  state.canActError = null;
});

test("listReports maps reporter and resolver and orders closed reports by resolution", async () => {
  state.reportRows = [[...reportRow(20).slice(0, 14), "resolver"]];
  state.counts = [1];

  const result = await repo.listReports({ status: "closed", type: "shout", reason: "spam" }, 10, 20);

  expect(result.total).toBe(1);
  expect(result.rows[0]).toMatchObject({
    id: 20,
    targetType: "shout",
    targetId: 12,
    reason: "spam",
    reporter: "reporter",
    resolver: "resolver",
  });
  const query = state.queries[0]!;
  expect(query.sql).toContain('left join "users" "reporter"');
  expect(query.sql).toContain('left join "users" "resolver"');
  expect(query.sql).toContain('order by "reports"."resolved_at" desc');
  expect(query.params).toEqual(["closed", "shout", "spam", 10, 20]);
});

test("listReports orders open reports by filing time and can include all types", async () => {
  const result = await repo.listReports({ status: "all", type: null, reason: null }, 5, 0);

  expect(result).toEqual({ rows: [], total: 0 });
  const query = state.queries[0]!;
  expect(query.sql).not.toContain('"reports"."status" =');
  expect(query.sql).toContain('order by "reports"."created_at" desc');
  expect(query.params).toEqual([5]);
});

test("facet groups counts by type or reason", async () => {
  state.reportRows = [
    ["shout", 2],
    ["dm", 1],
  ];

  expect(await repo.facet("open", "type")).toEqual({ shout: 2, dm: 1 });
  expect(state.queries[0]!.sql).toContain('group by "reports"."target_type"');

  state.reportRows = [["spam", 3]];
  expect(await repo.facet("closed", "reason")).toEqual({ spam: 3 });
  expect(state.queries[1]!.sql).toContain('"reports"."status" =');

  state.queries = [];
  expect(await repo.facet("closed", "reason")).toEqual({ spam: 3 });
  expect(state.queries).toHaveLength(0);
});

test("openCount counts open reports", async () => {
  state.counts = [5];

  expect(await repo.openCount()).toBe(5);
  expect(state.queries[0]!.sql).toContain('"reports"."status" =');
});

test("otherOpenCounts groups open reports by target", async () => {
  state.otherRows = [
    ["shout", 12, 3],
    ["dm", 30, 1],
  ];

  expect(
    await repo.otherOpenCounts([
      { targetType: "shout", targetId: 12 },
      { targetType: "dm", targetId: 30 },
    ])
  ).toEqual(
    new Map([
      ["shout:12", 3],
      ["dm:30", 1],
    ])
  );
  expect(state.queries[0]!.sql).toContain("group by");
  expect(await repo.otherOpenCounts([])).toEqual(new Map());
});

test("removedMessages finds soft-deleted direct messages in one query", async () => {
  state.messageRows = [[30]];
  expect(await repo.removedMessages([30, 99])).toEqual(new Set([30]));
  expect(state.queries[0]!.params).toEqual([30, 99]);

  state.groupMessageRows = [[40]];
  expect(await repo.removedGroupMessages([40, 41])).toEqual(new Set([40]));
  expect(await repo.removedMessages([])).toEqual(new Set());
});

test("findReport returns the row or null", async () => {
  state.reportRows = [reportRow(20)];
  expect(await repo.findReport(20)).toMatchObject({ id: 20, targetType: "shout" });

  state.reportRows = [];
  expect(await repo.findReport(99)).toBeNull();
});

test("dismissing a report closes its reports without touching content", async () => {
  state.lockedRows = [[20]];
  state.target = { authorId: null, where: "a shout", author: "alice", text: "bad", link: "/x" };
  state.closed = 2;

  expect(
    await repo.resolve(me, { id: 20, targetType: "shout", targetId: 12, reason: "spam" } as never, "dismiss", "why", [])
  ).toBe(2);

  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.calls).toEqual([
    ["target", tx, "shout", 12],
    ["close", tx, "shout", 12, "dismissed", 1, "why"],
  ]);
  expect(state.audits[0]![2]).toMatchObject({
    action: "report.dismiss",
    targetType: "shout",
    targetId: 12,
    label: "a shout by alice",
    subjectId: null,
    note: "why",
    data: { report: 20, closed: 2, reason: "spam" },
  });
  expect(state.announced).toEqual([[]]);
});

test("removing reported content records the removal before announcing it", async () => {
  state.lockedRows = [[20]];
  state.target = { authorId: 9, where: "a shout", author: "alice", text: "bad", link: "/x" };
  state.removed = { id: 12 };
  state.closed = 1;

  expect(
    await repo.resolve(me, { id: 20, targetType: "shout", targetId: 12, reason: "spam" } as never, "remove", "why", [])
  ).toBe(1);

  expect(state.calls).toContainEqual(["remove", tx, "shout", 12, 1]);
  expect(state.audits[0]![2]).toMatchObject({ action: "report.remove", subjectId: null });
  expect(state.announced).toEqual([[state.removed]]);
});

test("report management alone cannot suspend accounts or remove content", async () => {
  const delegate = {
    ...me,
    access: { owner: false, roles: [], permissions: ["reports.manage"] as import("../../shared/access").Permission[] },
  };
  for (const action of ["remove", "suspend", "mute"] as const) {
    await expect(
      repo.resolve(delegate, { id: 20, targetType: "shout", targetId: 12, reason: "spam" } as never, action, "why", [])
    ).rejects.toMatchObject({ status: 403 });
  }
  expect(state.queries).toHaveLength(0);
});

test("a decision cannot remove content that is already gone", async () => {
  state.lockedRows = [[20]];

  await expect(
    repo.resolve(me, { id: 20, targetType: "shout", targetId: 12, reason: "spam" } as never, "remove", "why", [])
  ).rejects.toMatchObject({ key: "reportedContentGoneDismiss" });
  expect(state.events).toEqual(["begin", "rollback"]);
  expect(state.calls).toEqual([["target", tx, "shout", 12]]);
});

test("suspending and muting require a live author and the right target", async () => {
  state.lockedRows = [[20]];
  state.target = { authorId: 9, where: "a shout", author: "alice", text: "bad", link: "/x" };

  await expect(
    repo.resolve(me, { id: 20, targetType: "shout", targetId: 12, reason: "spam" } as never, "suspend", "why", [])
  ).rejects.toMatchObject({ key: "authorsAccountNoLongerExists" });

  state.target = { ...state.target, targetType: "shout" };
  await expect(
    repo.resolve(me, { id: 20, targetType: "shout", targetId: 12, reason: "spam" } as never, "mute", "why", [])
  ).rejects.toMatchObject({ key: "mutingOnlyReportedMessages" });
});

test("a report closed by a competing decision is refused", async () => {
  state.lockedRows = [];

  await expect(
    repo.resolve(me, { id: 20, targetType: "shout", targetId: 12, reason: "spam" } as never, "dismiss", "why", [])
  ).rejects.toMatchObject({ key: "reportAlreadyResolved" });
  expect(state.announced).toEqual([]);
});

test("dismissAll deduplicates targets and closes every open report about them", async () => {
  state.selectedRows = [reportRow(20), reportRow(21)];
  state.lockedRows = [[20], [21]];
  state.target = { authorId: null, where: "a shout", author: "alice", text: "bad", link: "/x" };
  state.updatedRows = [
    ["shout", 12],
    ["shout", 12],
  ];

  expect(await repo.dismissAll(me, [20, 21], "bulk")).toBe(2);

  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.calls).toEqual([["targets", tx, [["shout", 12]]]]);
  expect(state.manyAudits[0]![2]).toHaveLength(1);
  expect((state.manyAudits[0]![2] as Record<string, unknown>[])[0]).toMatchObject({
    action: "report.dismiss",
    targetId: 12,
    note: "bulk",
    data: { report: 20, closed: 2, reason: "spam" },
  });
});

test("dismissAll does nothing without ids or open rows", async () => {
  expect(await repo.dismissAll(me, [], "noop")).toBe(0);
  expect(state.events).toEqual([]);

  expect(await repo.dismissAll(me, [20], "noop")).toBe(0);
  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.queries).toHaveLength(1);
});
