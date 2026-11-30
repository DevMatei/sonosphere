import { beforeEach, expect, test } from "bun:test";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pg-proxy";
import { COSMETIC_SLOTS, COSMETICS, type CosmeticSlot } from "../../shared/cosmetics";
import type { Tx } from "../db/client";
import { INVITE_GRANT_NOTE, inviteGrant, seedCatalog } from "./catalog";

type Query = { sql: string; params: unknown[] };

const seededColumns = 5;
const queries: Query[] = [];
const tx = drizzle(async (sql, params) => {
  queries.push({ sql, params });
  return { rows: [] };
});

beforeEach(() => {
  queries.length = 0;
});

const seededRows = () => {
  const [query] = queries;
  if (!query) throw new Error("seedCatalog did not query");
  return Array.from({ length: COSMETICS.length }, (_, index) =>
    query.params.slice(index * seededColumns, (index + 1) * seededColumns)
  );
};

test("seeding writes every catalog item with its variants serialized as JSON", async () => {
  await seedCatalog(tx as unknown as Tx);

  expect(queries).toHaveLength(1);
  const [query] = queries;
  expect(query!.sql).toStartWith('insert into "cosmetics"');
  expect(query!.sql).toContain("on conflict do nothing");
  expect(query!.params).toHaveLength(COSMETICS.length * seededColumns);
  COSMETICS.forEach((item, index) => {
    expect(query!.params.slice(index * seededColumns, (index + 1) * seededColumns)).toEqual([
      item.id,
      item.name,
      item.slot,
      item.description,
      JSON.stringify(item.colors),
    ]);
  });
});

test("seeded rows use known ids and slots, with no duplicate ids", async () => {
  await seedCatalog(tx as unknown as Tx);

  const rows = seededRows();
  expect(new Set(rows.map(([id]) => id)).size).toBe(COSMETICS.length);
  for (const [id, , slot] of rows) {
    expect(COSMETIC_SLOTS).toContain(slot as CosmeticSlot);
    expect(COSMETICS.find((item) => item.id === id && item.slot === slot)).toBeDefined();
  }
});

test("unknown ids and mismatched slots are not in the catalog", () => {
  expect(COSMETICS.find((item) => item.id === "ears.cat" && item.slot === "accessory")).toBeDefined();
  expect(COSMETICS.find((item) => item.id === "ears.unknown")).toBeUndefined();
  expect(COSMETICS.find((item) => item.id === "ears.cat" && item.slot === "frame")).toBeUndefined();
  expect((COSMETIC_SLOTS as readonly string[]).includes("hat")).toBe(false);
});

test("invite grants require the invite note and no granting user", () => {
  const query = new PgDialect().sqlToQuery(inviteGrant!);

  expect(query.sql).toContain('"user_cosmetics"."granted_by" is null');
  expect(query.sql).toContain('"user_cosmetics"."note" = $1');
  expect(query.params).toEqual([INVITE_GRANT_NOTE]);
  expect(INVITE_GRANT_NOTE).toBe("invite tier");
});
