import { sql, type AnyColumn, type SQL } from "drizzle-orm";
import type { Tx } from "../db/client";

export type ItemMove = { source: number; target: number };

export function movePairs(moves: ItemMove[]) {
  const sources = moves.map(({ source }) => source);
  const targets = moves.map(({ target }) => target);
  return sql`unnest(${sql.param(sources)}::int[], ${sql.param(targets)}::int[]) AS move(source, target)`;
}

export async function moveRefsTx(tx: Tx, pairs: SQL, column: AnyColumn, scope = sql`true`, uniqueBy: AnyColumn[] = []) {
  const key = sql.identifier(column.name);
  const matches = uniqueBy.map(({ name }) => {
    const key = sql.identifier(name);
    return sql`saved.${key} IS NOT DISTINCT FROM ref.${key}`;
  });
  const available = matches.length
    ? sql`NOT EXISTS (
        SELECT FROM ${column.table} AS saved
        WHERE saved.${key} = move.target AND ${sql.join(matches, sql` AND `)}
      )`
    : sql`true`;
  await tx.execute(sql`
    UPDATE ${column.table} AS ref SET ${key} = move.target
    FROM ${pairs} WHERE ref.${key} = move.source AND ${scope} AND ${available}
  `);
  if (matches.length) {
    await tx.execute(sql`
      DELETE FROM ${column.table} AS ref USING ${pairs}
      WHERE ref.${key} = move.source AND ${scope}
    `);
  }
}
