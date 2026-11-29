UPDATE "wikis" w SET "version" = r.n FROM (
  SELECT "id", row_number() OVER (PARTITION BY "item_type", "item_id" ORDER BY "version", "id") AS n
  FROM "wikis"
  WHERE ("item_type", "item_id") IN (
    SELECT "item_type", "item_id" FROM "wikis" GROUP BY "item_type", "item_id", "version" HAVING count(*) > 1
  )
) r WHERE w."id" = r."id" AND w."version" <> r.n;--> statement-breakpoint
DROP INDEX "wikis_item";--> statement-breakpoint
CREATE UNIQUE INDEX "wikis_item" ON "wikis" USING btree ("item_type","item_id","version");
