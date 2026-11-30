ALTER TABLE "dm_threads" ADD COLUMN "last_message_id" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE "dm_threads" AS t SET "last_message_id" = COALESCE((SELECT max(m."id") FROM "dm_messages" AS m WHERE m."thread_id" = t."id"), 0);
