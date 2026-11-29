import { expect, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Tx } from "../db/client";
import { deleteShoutTx } from "./delete";

type Query = { sql: string; params: unknown[] };

function fakeDb(found: unknown[][], deleted: unknown[][]) {
  const queries: Query[] = [];
  const db = drizzle(async (sql, params) => {
    queries.push({ sql, params });
    const rows = queries.length === 1 ? found : queries.length === 2 ? deleted : [];
    return { rows };
  });
  return { db, queries };
}

test("deleting a leaf shout removes its row", async () => {
  const { db, queries } = fakeDb([[7]], [[7]]);
  await deleteShoutTx(db as unknown as Tx, 7);

  expect(queries).toHaveLength(2);
  expect(queries[0].sql).toContain("for update");
  expect(queries[1].sql).toContain('delete from "shouts"');
  expect(queries[1].sql).toContain("not exists");
  expect(queries[1].sql).toContain('"replies"."parent_id"');
  expect(queries[1].params).toEqual([7, 7]);
});

test("deleting a shout with replies keeps a placeholder", async () => {
  const { db, queries } = fakeDb([[7]], []);
  await deleteShoutTx(db as unknown as Tx, 7);

  expect(queries).toHaveLength(3);
  expect(queries[2].sql).toContain('update "shouts"');
  expect(queries[2].params).toEqual(["", true, 7]);
});

test("deleting a missing shout does nothing", async () => {
  const { db, queries } = fakeDb([], []);
  await deleteShoutTx(db as unknown as Tx, 7);

  expect(queries).toHaveLength(1);
});
