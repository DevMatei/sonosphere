ALTER TABLE "dm_group_members" ADD COLUMN "unread" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE "dm_group_members" AS g SET "unread" = (
  SELECT count(*) FROM "dm_group_messages" AS m
  WHERE m."group_id" = g."group_id"
    AND m."id" > greatest(g."read_id", g."cleared_id")
    AND m."sender_id" <> g."user_id"
    AND m."deleted_at" IS NULL
    AND m."event" IS NULL
);
