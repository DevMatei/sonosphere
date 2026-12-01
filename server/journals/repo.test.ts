import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Tx } from "../db/client";

type Query = { sql: string; params: unknown[] };

const AT = 1_700_000_000;

const state = {
  responses: [] as unknown[][],
  queries: [] as Query[],
  events: [] as string[],
  failOn: "",
};

const db = drizzle(async (sql, params) => {
  state.queries.push({ sql, params });
  if (state.failOn && sql.includes(state.failOn)) throw new Error("database went away");
  return { rows: state.responses.shift() ?? [] };
});

mock.module("../db/client", () => ({
  db,
  transact: async <T>(fn: (connection: Tx) => Promise<T>): Promise<T> => {
    state.events.push("begin");
    try {
      const result = await fn(db as unknown as Tx);
      state.events.push("commit");
      return result;
    } catch (error) {
      state.events.push("rollback");
      throw error;
    }
  },
}));
mock.module("../util", () => ({
  first: async <T>(rows: PromiseLike<T[]>): Promise<T | null> => (await rows)[0] ?? null,
  now: () => AT,
}));

const repo = await import("./repo");

const row = (id: number, userId: number, title: string, body: string, createdAt: number, updatedAt: number) => [
  id,
  userId,
  title,
  body,
  createdAt,
  updatedAt,
];

const stored = (
  id: number,
  userId = 7,
  title = "A post",
  body = "A long enough body.",
  createdAt = 100,
  updatedAt = 110
) => ({
  id,
  userId,
  title,
  body,
  createdAt,
  updatedAt,
});

beforeEach(() => {
  state.responses = [];
  state.queries = [];
  state.events = [];
  state.failOn = "";
});

test("journalsOf lists one user's journals newest first with paging", async () => {
  state.responses = [[row(4, 7, "Newest", "Newest body.", 200, 210), row(3, 7, "Older", "Older body.", 100, 110)]];

  expect(await repo.journalsOf(7, 5, 10)).toEqual([
    stored(4, 7, "Newest", "Newest body.", 200, 210),
    stored(3, 7, "Older", "Older body.", 100, 110),
  ]);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('from "journals"');
  expect(query!.sql).toContain('"journals"."user_id" = $1');
  expect(query!.sql).toContain('order by "journals"."created_at" desc, "journals"."id" desc');
  expect(query!.sql).toContain("limit $2 offset $3");
  expect(query!.params).toEqual([7, 5, 10]);
});

test("journalsWithCommentCounts returns an empty page without querying comments", async () => {
  state.responses = [[]];

  expect(await repo.journalsWithCommentCounts(7, 10, 0)).toEqual({ items: [], total: 0 });

  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.params).toEqual([7, 10]);
});

test("journalsWithCommentCounts preserves the total when the offset is beyond the last post", async () => {
  state.responses = [[], [[2]]];

  expect(await repo.journalsWithCommentCounts(7, 10, 20)).toEqual({ items: [], total: 2 });
  expect(state.queries.map(({ params }) => params)).toEqual([[7, 10, 20], [7]]);
});

test("journalsWithCommentCounts counts live comments and folds the total into the page", async () => {
  state.responses = [
    [
      [4, 7, "A post", "A long enough body.", 100, 110, 2],
      [5, 7, "Another", "Another long body.", 90, 95, 2],
    ],
    [[4, 2]],
  ];

  expect(await repo.journalsWithCommentCounts(7, 10, 20)).toEqual({
    items: [
      {
        id: 4,
        userId: 7,
        title: "A post",
        excerpt: "A long enough body.",
        createdAt: 100,
        updatedAt: 110,
        comments: 2,
      },
      {
        id: 5,
        userId: 7,
        title: "Another",
        excerpt: "Another long body.",
        createdAt: 90,
        updatedAt: 95,
        comments: 0,
      },
    ],
    total: 2,
  });

  expect(state.queries).toHaveLength(2);
  const [journals, comments] = state.queries;
  expect(journals!.sql).toContain("left(");
  expect(journals!.sql).toContain("count(*) over ()");
  expect(journals!.params).toEqual([7, 10, 20]);
  expect(comments!.sql).toContain('from "shouts"');
  expect(comments!.sql).toContain('"shouts"."target_type" = $1');
  expect(comments!.sql).toContain('"shouts"."deleted" = $2');
  expect(comments!.sql).toContain('"shouts"."target_id" in ($3, $4)');
  expect(comments!.sql).toContain('group by "shouts"."target_id"');
  expect(comments!.params).toEqual(["journal", false, 4, 5]);
});

test("findJournalWithAuthor joins the author and returns null when absent", async () => {
  state.responses = [[]];

  expect(await repo.findJournalWithAuthor(4)).toBeNull();
  expect(state.queries[0]!.sql).toContain('inner join "users"');
  expect(state.queries[0]!.sql).toContain('"journals"."id" = $1');
  expect(state.queries[0]!.params).toEqual([4, 1]);
});

test("findJournal looks up one id and returns null when it is absent", async () => {
  state.responses = [[row(4, 7, "A post", "A long enough body.", 100, 110)]];

  expect(await repo.findJournal(4)).toEqual(stored(4));
  expect(state.queries[0]!.sql).toContain('"journals"."id" = $1');
  expect(state.queries[0]!.sql).toContain("limit $2");
  expect(state.queries[0]!.params).toEqual([4, 1]);

  state.responses = [[]];
  expect(await repo.findJournal(99)).toBeNull();
});

test("findOwnJournal scopes the lookup to the owner", async () => {
  state.responses = [[row(4, 7, "A post", "A long enough body.", 100, 110)]];

  expect(await repo.findOwnJournal(4, 7)).toEqual(stored(4));
  expect(state.queries[0]!.sql).toContain('"journals"."id" = $1');
  expect(state.queries[0]!.sql).toContain('"journals"."user_id" = $2');
  expect(state.queries[0]!.params).toEqual([4, 7, 1]);

  state.responses = [[]];
  expect(await repo.findOwnJournal(4, 9)).toBeNull();
});

test("commentCount counts live journal shouts", async () => {
  state.responses = [[{ count: 3 }]];

  expect(await repo.commentCount(4)).toBe(3);

  const [query] = state.queries;
  expect(query!.sql).toContain('select count(*) as count from "shouts"');
  expect(query!.sql).toContain('"shouts"."target_type" = $1');
  expect(query!.sql).toContain('"shouts"."deleted" = $2');
  expect(query!.sql).toContain('"shouts"."target_id" = $3');
  expect(query!.params).toEqual(["journal", false, 4]);
});

test("createJournal inserts the text with both timestamps and returns the id", async () => {
  state.responses = [[[41]]];

  expect(await repo.createJournal(7, { title: "A post", body: "A long enough body." })).toBe(41);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('insert into "journals"');
  expect(query!.sql).toContain("returning");
  expect(query!.params).toEqual([7, "A post", "A long enough body.", AT, AT]);
});

test("createJournal refuses to return an id when the insert returned no row", async () => {
  state.responses = [[]];

  await expect(repo.createJournal(7, { title: "A post", body: "A long enough body." })).rejects.toThrow(
    "The post was not saved"
  );
});

test("updateJournal rewrites the text and stamps the edit", async () => {
  await repo.updateJournal(4, { title: "New title", body: "A newer and longer body." });

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('update "journals"');
  expect(query!.sql).toContain('"journals"."id" = $4');
  expect(query!.params).toEqual(["New title", "A newer and longer body.", AT, 4]);
});

test("dropJournal removes the comments and the journal in one transaction", async () => {
  state.responses = [[], []];

  await repo.dropJournal(4);

  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.queries).toHaveLength(2);
  expect(state.queries[0]!.sql).toContain('delete from "shouts"');
  expect(state.queries[0]!.sql).toContain('"shouts"."target_type" = $1');
  expect(state.queries[0]!.sql).toContain('"shouts"."target_id" = $2');
  expect(state.queries[0]!.params).toEqual(["journal", 4]);
  expect(state.queries[1]!.sql).toContain('delete from "journals"');
  expect(state.queries[1]!.params).toEqual([4]);
});

test("a failed journal delete rolls the comment cleanup back", async () => {
  state.failOn = 'delete from "journals"';

  await expect(repo.dropJournal(4)).rejects.toThrow("Failed query");

  expect(state.events).toEqual(["begin", "rollback"]);
  expect(state.queries).toHaveLength(2);
  expect(state.queries[0]!.sql).toContain('delete from "shouts"');
  expect(state.queries[1]!.sql).toContain('delete from "journals"');
});
