import { expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";

const queries: { sql: string; params: unknown[] }[] = [];
const db = drizzle(async (sql, params) => {
  queries.push({ sql, params });
  if (sql.includes('from "users"')) {
    return {
      rows: [
        [true, "default", null, null, 1, "alice", "", "", null, false],
        [true, "default", null, null, 2, "bob", "", "", null, true],
        [true, "default", null, null, 3, "charlie", "", "", null, false],
      ],
    };
  }
  if (sql.includes('from "user_tracks"')) return { rows: [[1, 42]] };
  if (sql.includes('from "user_equipped"')) return { rows: [[1, "name_fx", "name.sparkle", "{}"]] };
  throw new Error(`Unexpected query: ${sql}`);
});

mock.module("../db/client", () => ({ db }));
mock.module("../account/usernames", () => ({ aliasUser: async () => null }));

const { searchUsers } = await import("./repo");

test("user search batches cosmetics for the returned page and skips the pagination row", async () => {
  const { users, more } = await searchUsers({ term: "listener", limit: 2, offset: 2 });

  expect(more).toBe(true);
  expect(users).toMatchObject([
    { id: 1, playcount: 42, cosmetics: [{ slot: "name_fx", id: "name.sparkle", options: {} }] },
    { id: 2, playcount: 0, cosmetics: [] },
  ]);
  expect(users).toHaveLength(2);
  const [page, counts, cosmetics] = queries;
  expect(queries).toHaveLength(3);
  expect(page?.params.slice(-2)).toEqual([3, 2]);
  expect(page?.params).toContain("%listener%");
  expect(counts?.params).toEqual([1]);
  expect(cosmetics?.params).toEqual([true, 1, 2]);
});

test("one- and two-character user searches use an escaped prefix", async () => {
  for (const [term, pattern] of [
    ["あ", "あ%"],
    ["a_", "a\\_%"],
  ]) {
    queries.length = 0;
    await searchUsers({ term, limit: 2, offset: 0 });
    expect(queries[0]!.params.filter((param) => param === pattern)).toHaveLength(2);
  }
});
