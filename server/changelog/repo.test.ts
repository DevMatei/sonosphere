import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { AuditEntry } from "../site/audit";

type Query = { sql: string; params: unknown[] };
type Audit = { actor: { id: number | null; username: string }; entry: AuditEntry };

const AT = 1_700_000_000;

const state = {
  rows: [] as unknown[][],
  queries: [] as Query[],
  events: [] as string[],
  audits: [] as Audit[],
  auditFails: false,
};

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  return { rows: state.rows };
});

mock.module("../db/client", () => ({
  db: tx,
  transact: async <T>(fn: (connection: typeof tx) => Promise<T>): Promise<T> => {
    state.events.push("begin");
    try {
      const result = await fn(tx);
      state.events.push("commit");
      return result;
    } catch (error) {
      state.events.push("rollback");
      throw error;
    }
  },
}));
mock.module("../site/audit", () => ({
  auditTx: async (_conn: unknown, actor: Audit["actor"], entry: AuditEntry) => {
    if (state.auditFails) throw new Error("audit failed");
    state.audits.push({ actor, entry });
  },
}));
mock.module("../util", () => ({
  first: async <T>(rows: PromiseLike<T[]>): Promise<T | null> => (await rows)[0] ?? null,
  now: () => AT,
}));

const repo = await import("./repo");

const actor = { id: 1, username: "admin" };
const post = {
  id: 4,
  title: "Release notes",
  body: "A long enough changelog body.",
  author: "admin",
  editor: "admin",
  createdAt: 100,
  updatedAt: 100,
};

beforeEach(() => {
  state.rows = [];
  state.queries = [];
  state.events = [];
  state.audits = [];
  state.auditFails = false;
});

test("posts lists newest first with the requested limit and offset", async () => {
  state.rows = [[4, "Release notes", "A long enough changelog body.", "admin", "editor", 200, 150, false]];

  expect(await repo.posts(10, 20)).toEqual([
    {
      id: 4,
      title: "Release notes",
      body: "A long enough changelog body.",
      author: "admin",
      editor: "editor",
      createdAt: 200,
      updatedAt: 150,
      truncated: false,
    },
  ]);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('from "changelog_posts"');
  expect(query!.sql).toContain('order by "changelog_posts"."created_at" desc, "changelog_posts"."id" desc');
  expect(query!.params).toEqual([1500, 1500, 10, 20]);
});

test("postCount reads the table count and falls back to zero", async () => {
  state.rows = [[42]];
  expect(await repo.postCount()).toBe(42);
  expect(state.queries[0]!.sql).toContain('select count(*) from "changelog_posts"');

  state.rows = [];
  expect(await repo.postCount()).toBe(0);
});

test("findPost looks up one id and returns null when it is absent", async () => {
  state.rows = [[4, "Release notes", "A long enough changelog body.", "admin", "admin", 100, 100]];

  expect(await repo.findPost(4)).toEqual(post);
  expect(state.queries[0]!.sql).toContain('"changelog_posts"."id" = $1');
  expect(state.queries[0]!.params).toEqual([4, 1]);

  state.rows = [];
  expect(await repo.findPost(99)).toBeNull();
});

test("savePost inserts a new post and audits it in the same transaction", async () => {
  state.rows = [[9]];

  expect(await repo.savePost(actor, { title: "Release notes", body: "A long enough changelog body." })).toEqual({
    id: 9,
  });

  expect(state.events).toEqual(["begin", "commit"]);
  const [query] = state.queries;
  expect(query!.sql).toContain('insert into "changelog_posts"');
  expect(query!.params).toEqual(["Release notes", "A long enough changelog body.", "admin", "admin", AT, AT]);
  expect(state.audits).toEqual([
    {
      actor,
      entry: { action: "changelog.create", targetType: "changelog", targetId: 9, label: "Release notes" },
    },
  ]);
});

test("savePost updates an existing post and audits the change", async () => {
  state.rows = [[9]];

  expect(await repo.savePost(actor, { title: "New title", body: "A newer changelog body." }, 9)).toEqual({ id: 9 });

  expect(state.events).toEqual(["begin", "commit"]);
  const [query] = state.queries;
  expect(query!.sql).toContain('update "changelog_posts"');
  expect(query!.params).toEqual(["New title", "A newer changelog body.", "admin", AT, 9]);
  expect(state.audits).toEqual([
    {
      actor,
      entry: { action: "changelog.update", targetType: "changelog", targetId: 9, label: "New title" },
    },
  ]);
});

test("updating a missing post commits without an audit", async () => {
  expect(await repo.savePost(actor, { title: "New title", body: "A newer changelog body." }, 99)).toBeNull();

  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.audits).toEqual([]);
});

test("deletePost removes the post and records why it went", async () => {
  await repo.deletePost(actor, post, "  outdated  ");

  expect(state.events).toEqual(["begin", "commit"]);
  const [query] = state.queries;
  expect(query!.sql).toContain('delete from "changelog_posts"');
  expect(query!.params).toEqual([4]);
  expect(state.audits).toEqual([
    {
      actor,
      entry: {
        action: "changelog.delete",
        targetType: "changelog",
        targetId: 4,
        label: "Release notes",
        note: "  outdated  ",
      },
    },
  ]);
});

test("a failed audit rolls the delete back", async () => {
  state.auditFails = true;

  await expect(repo.deletePost(actor, post, "outdated")).rejects.toThrow("audit failed");

  expect(state.events).toEqual(["begin", "rollback"]);
  expect(state.queries).toHaveLength(1);
  expect(state.audits).toEqual([]);
});
