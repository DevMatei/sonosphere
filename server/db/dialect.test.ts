import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { relayMirrors, scrobbles, tags } from "./schema";
import { flag, jsonField, localTimestamp, matches, timeBucket } from "./dialect";

const dialect = new PgDialect();
const compile = (expression: ReturnType<typeof localTimestamp>) => dialect.sqlToQuery(expression);

test("a named zone follows daylight saving on the database clock", () => {
  const query = compile(localTimestamp(scrobbles.playedAt, "Europe/Paris"));

  expect(query.sql).toBe(`to_timestamp("scrobbles"."played_at") AT TIME ZONE $1`);
  expect(query.params).toEqual(["Europe/Paris"]);
});

test("a fixed offset is applied as integer seconds before using UTC", () => {
  const query = compile(localTimestamp(scrobbles.playedAt, -18_000));

  expect(query.sql).toBe(`to_timestamp("scrobbles"."played_at" + $1::integer) AT TIME ZONE 'UTC'`);
  expect(query.params).toEqual([-18_000]);
});

test("time buckets use the reader's clock for hours, days and months", () => {
  const hour = compile(timeBucket(scrobbles.playedAt, "hour", "UTC"));
  expect(hour.sql).toBe(`EXTRACT(HOUR FROM to_timestamp("scrobbles"."played_at") AT TIME ZONE $1)::integer`);
  expect(hour.params).toEqual(["UTC"]);

  const day = compile(timeBucket(scrobbles.playedAt, "day", 3600));
  expect(day.sql).toBe(`to_char(to_timestamp("scrobbles"."played_at" + $1::integer) AT TIME ZONE 'UTC', 'YYYY-MM-DD')`);
  expect(day.params).toEqual([3600]);

  const month = compile(timeBucket(scrobbles.playedAt, "month"));
  expect(month.sql).toBe(`to_char(to_timestamp("scrobbles"."played_at" + $1::integer) AT TIME ZONE 'UTC', 'YYYY-MM')`);
  expect(month.params).toEqual([0]);
});

test("weeks are Monday based, either through the local timestamp or a fixed offset", () => {
  const zoned = compile(timeBucket(scrobbles.playedAt, "week", "Europe/Paris"));
  expect(zoned.sql).toBe(
    `((EXTRACT(EPOCH FROM to_timestamp("scrobbles"."played_at") AT TIME ZONE $1)::bigint + 259200) / 604800)`
  );
  expect(zoned.params).toEqual(["Europe/Paris"]);

  const fixed = compile(timeBucket(scrobbles.playedAt, "week", 7200));
  expect(fixed.sql).toBe(`(("scrobbles"."played_at" + $1::integer + 259200) / 604800)`);
  expect(fixed.params).toEqual([7200]);
});

test("boolean flags compile to numeric CASE expressions", () => {
  const query = compile(flag(sql`${scrobbles.playedAt} > 0`));

  expect(query.sql).toBe(`(CASE WHEN "scrobbles"."played_at" > 0 THEN 1 ELSE 0 END)`);
  expect(query.params).toEqual([]);
});

test("json fields are read as text and matches escape wildcard input", () => {
  const field = compile(jsonField(relayMirrors.submission, "venue"));
  expect(field.sql).toBe(`("relay_mirrors"."submission"::jsonb ->> $1)`);
  expect(field.params).toEqual(["venue"]);

  const like = compile(matches(tags.name, "%rock\\_%"));
  expect(like.sql).toBe(`"tags"."name" ILIKE $1 ESCAPE '\\'`);
  expect(like.params).toEqual(["%rock\\_%"]);
});
