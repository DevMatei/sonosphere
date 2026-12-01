import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Tx } from "../db/client";

type Query = { sql: string; params: unknown[] };

const state = {
  rows: [] as unknown[][],
  queries: [] as Query[],
  locked: false,
  top: 0,
  nextVersion: 1,
  revision: [] as unknown[],
};

const tx = drizzle(async (sql, params) => {
  state.queries.push({ sql, params });
  const query = sql.toLowerCase();
  if (query.includes("pg_advisory_xact_lock")) return { rows: [] };
  if (query.includes('from "wiki_locks"')) {
    if (query.includes('left join "users"')) return { rows: state.rows };
    return { rows: state.locked ? [["artist"]] : [] };
  }
  if (query.includes('max("version")')) return { rows: [[state.top]] };
  if (query.startsWith('insert into "wiki_versions"')) return { rows: [[state.nextVersion]] };
  if (query.startsWith('insert into "wikis"')) return { rows: [state.revision] };
  return { rows: state.rows };
});

mock.module("../db/client", () => ({
  db: tx,
  transact: async <T>(fn: (connection: Tx) => Promise<T>): Promise<T> => fn(tx as unknown as Tx),
}));

const repo = await import("./repo");

beforeEach(() => {
  state.rows = [];
  state.queries = [];
  state.locked = false;
  state.top = 0;
  state.nextVersion = 1;
  state.revision = [];
});

test("latestWiki returns the newest revision with its author", async () => {
  state.rows = [["Words about the artist", 3, 100, "member"]];

  expect(await repo.latestWiki("artist", 7)).toEqual({
    content: "Words about the artist",
    version: 3,
    createdAt: 100,
    author: "member",
  });

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('from "wikis"');
  expect(query!.sql).toContain('left join "users"');
  expect(query!.sql).toContain('order by "wikis"."version" desc');
  expect(query!.sql).toContain("limit");
  expect(query!.params).toEqual(["artist", 7, 1]);
});

test("latestWiki returns null when the item has no wiki", async () => {
  expect(await repo.latestWiki("artist", 7)).toBeNull();
});

test("wikiLock returns the lock and the moderator who set it", async () => {
  state.rows = [["artist", 7, 2, "moderator", "Edit war", 100]];

  expect(await repo.wikiLock("artist", 7)).toEqual({
    itemType: "artist",
    itemId: 7,
    lockedById: 2,
    lockedBy: "moderator",
    reason: "Edit war",
    createdAt: 100,
  });

  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.sql).toContain('left join "users"');
  expect(state.queries[0]!.params).toEqual(["artist", 7, 1]);
});

test("wikiLock returns null for an unlocked item", async () => {
  expect(await repo.wikiLock("artist", 7)).toBeNull();
});

test("wikiHistory pages backwards from the before version", async () => {
  state.rows = [
    [11, 5, "Fifth", false, 100, "member"],
    [10, 4, "Fourth", false, 90, null],
  ];

  expect(await repo.wikiHistory("artist", 7, 2, 6)).toEqual([
    { id: 11, version: 5, content: "Fifth", truncated: false, createdAt: 100, author: "member" },
    { id: 10, version: 4, content: "Fourth", truncated: false, createdAt: 90, author: null },
  ]);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('"wikis"."version" <');
  expect(query!.sql).toContain('order by "wikis"."version" desc');
  expect(query!.params).toEqual([500, 500, "artist", 7, 6, 2]);
});

test("wikiHistory starts at the newest version when before is omitted", async () => {
  await repo.wikiHistory("artist", 7, 2);

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).not.toContain('"wikis"."version" <');
  expect(query!.params).toEqual([500, 500, "artist", 7, 2]);
});

test("a new version locks the item, checks the base and inserts the revision", async () => {
  state.revision = ["Fresh text", 1, 100, "member"];

  expect(await repo.addWikiVersion("artist", 7, "Fresh text", 3, 0)).toEqual({
    content: "Fresh text",
    version: 1,
    createdAt: 100,
    author: "member",
  });

  expect(state.queries).toHaveLength(5);
  expect(state.queries[0]!.sql).toContain("pg_advisory_xact_lock(727003");
  expect(state.queries[0]!.params).toEqual(["artist", 7]);
  expect(state.queries[1]!.sql).toContain('from "wiki_locks"');
  expect(state.queries[2]!.sql).toContain('MAX("version")');
  expect(state.queries[2]!.params).toEqual(["artist", 7]);
  expect(state.queries[3]!.sql).toContain('insert into "wiki_versions"');
  expect(state.queries[3]!.sql).toContain("on conflict");
  expect(state.queries[3]!.params.slice(0, 3)).toEqual(["artist", 7, 1]);
  expect(state.queries[4]!.sql).toContain('insert into "wikis"');
  expect(state.queries[4]!.params.slice(0, 5)).toEqual(["artist", 7, "Fresh text", 3, 1]);
});

test("a stale base version is a conflict and writes nothing", async () => {
  state.top = 4;

  expect(await repo.addWikiVersion("artist", 7, "Fresh text", 3, 3)).toBe("conflict");

  expect(state.queries).toHaveLength(3);
});

test("a restore appends the exact text of a revision scoped to the item", async () => {
  const content = `  Old text\n${"x".repeat(600)}\n`;
  state.rows = [[content]];
  state.top = 9;
  state.nextVersion = 12;
  state.revision = [content, 12, 100, "member"];

  expect(await repo.addWikiVersion("artist", 7, { version: 3 }, 3, 9)).toEqual({
    content,
    version: 12,
    createdAt: 100,
    author: "member",
  });
  expect(state.queries[3]!.sql).toContain("for share");
  expect(state.queries[3]!.params).toEqual(["artist", 7, 3, 1]);
  expect(state.queries[5]!.params.slice(0, 5)).toEqual(["artist", 7, content, 3, 12]);
});

test("restoring a missing revision does not allocate a version", async () => {
  state.top = 9;

  expect(await repo.addWikiVersion("artist", 7, { version: 3 }, 3, 9)).toBe("missing");
  expect(state.queries).toHaveLength(4);
});

test("an omitted base version accepts the current top", async () => {
  state.top = 4;
  state.nextVersion = 5;
  state.revision = ["Fresh text", 5, 100, "member"];

  expect(await repo.addWikiVersion("artist", 7, "Fresh text", 3)).toMatchObject({ version: 5 });

  expect(state.queries).toHaveLength(5);
  expect(state.queries[3]!.params.slice(0, 3)).toEqual(["artist", 7, 5]);
  expect(state.queries[4]!.params.slice(0, 5)).toEqual(["artist", 7, "Fresh text", 3, 5]);
});

test("a non-staff edit of a locked item stops before reading the version", async () => {
  state.locked = true;

  expect(await repo.addWikiVersion("artist", 7, "Fresh text", 3, 0)).toBe("locked");

  expect(state.queries).toHaveLength(2);
  expect(state.queries[1]!.sql).toContain('from "wiki_locks"');
});

test("a staff edit ignores the lock check", async () => {
  state.locked = true;
  state.top = 2;
  state.nextVersion = 3;
  state.revision = ["Staff text", 3, 100, "admin"];

  expect(await repo.addWikiVersion("artist", 7, "Staff text", 3, 2, true)).toEqual({
    content: "Staff text",
    version: 3,
    createdAt: 100,
    author: "admin",
  });

  expect(state.queries).toHaveLength(4);
  expect(state.queries[1]!.sql).toContain('MAX("version")');
  expect(state.queries[3]!.params.slice(0, 5)).toEqual(["artist", 7, "Staff text", 3, 3]);
});
