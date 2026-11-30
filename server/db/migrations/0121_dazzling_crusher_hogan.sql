ALTER TABLE "dm_threads" ADD COLUMN "lo_unread" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "dm_threads" ADD COLUMN "hi_unread" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE "dm_threads" AS t SET
  "lo_unread" = (
    SELECT count(*) FROM "dm_messages" AS m
    WHERE m."thread_id" = t."id" AND m."sender_id" <> t."user_lo" AND m."deleted_at" IS NULL
      AND m."id" > greatest(t."lo_read", t."lo_cleared")
  ),
  "hi_unread" = (
    SELECT count(*) FROM "dm_messages" AS m
    WHERE m."thread_id" = t."id" AND m."sender_id" <> t."user_hi" AND m."deleted_at" IS NULL
      AND m."id" > greatest(t."hi_read", t."hi_cleared")
  );
