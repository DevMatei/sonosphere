import { sql, type AnyColumn, type SQL } from "drizzle-orm";

export type Bucket = "hour" | "day" | "week" | "month";

/** `clock` is an IANA zone name, whose offset follows each date's daylight saving, or a fixed offset in seconds. */
export function localTimestamp(seconds: AnyColumn, clock: string | number): SQL {
  return typeof clock === "string"
    ? sql`to_timestamp(${seconds}) AT TIME ZONE ${clock}`
    : sql`to_timestamp(${seconds} + ${clock}::integer) AT TIME ZONE 'UTC'`;
}

/** Hour of day (0-23), "YYYY-MM-DD", "YYYY-MM", or a Monday-based week number, on the reader's clock. */
export function timeBucket(seconds: AnyColumn, bucket: Bucket, clock: string | number = 0): SQL<string | number> {
  const local = localTimestamp(seconds, clock);
  if (bucket === "hour") return sql<number>`EXTRACT(HOUR FROM ${local})::integer`;
  if (bucket === "day") return sql`to_char(${local}, 'YYYY-MM-DD')`;
  if (bucket === "month") return sql`to_char(${local}, 'YYYY-MM')`;
  // the epoch fell on a Thursday, so three days are added before dividing into whole weeks
  const shifted =
    typeof clock === "string" ? sql`EXTRACT(EPOCH FROM ${local})::bigint` : sql`${seconds} + ${clock}::integer`;
  return sql<number>`((${shifted} + 259200) / 604800)`;
}

type PairValue = number | string;
const pairValue = (value: PairValue) => (typeof value === "number" ? sql`${value}::int` : sql`${value}::text`);

/** `(a, b) IN ((x1, y1), ...)`: the requested pairs only, not the cross product of their sets. */
export function pairsIn(
  a: AnyColumn | SQL,
  b: AnyColumn | SQL,
  pairs: readonly (readonly [PairValue, PairValue])[]
): SQL {
  const values = sql.join(
    pairs.map(([x, y]) => sql`(${pairValue(x)}, ${pairValue(y)})`),
    sql`, `
  );
  return sql`(${a}, ${b}) IN (${values})`;
}

export const flag = (condition: SQL): SQL<number> => sql<number>`(CASE WHEN ${condition} THEN 1 ELSE 0 END)`;

export const jsonField = (column: AnyColumn, key: string): SQL<string | null> =>
  sql<string | null>`(${column}::jsonb ->> ${key})`;

/** `pattern` comes from like() in server/util.ts. */
export const matches = (column: AnyColumn | SQL, pattern: string): SQL => sql`${column} ILIKE ${pattern} ESCAPE '\\'`;
