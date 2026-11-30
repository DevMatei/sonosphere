DELETE FROM "dm_flags" AS a
USING "dm_flags" AS b
WHERE a."user_id" = b."user_id" AND a."kind" = b."kind"
  AND a."resolved_at" IS NULL AND b."resolved_at" IS NULL AND a."id" > b."id";--> statement-breakpoint
CREATE UNIQUE INDEX "dm_flags_open_unique" ON "dm_flags" USING btree ("user_id","kind") WHERE "dm_flags"."resolved_at" IS NULL;
