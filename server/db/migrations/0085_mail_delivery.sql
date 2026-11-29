ALTER TABLE "mail_log" ALTER COLUMN "sent_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mail_log" ADD COLUMN "queued_at" integer;--> statement-breakpoint
UPDATE "mail_log" SET "queued_at" = "sent_at";--> statement-breakpoint
ALTER TABLE "mail_log" ALTER COLUMN "queued_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "outbox" ADD COLUMN "token" text;--> statement-breakpoint
ALTER TABLE "outbox" ADD COLUMN "message_id" text DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
CREATE INDEX "mail_log_queued" ON "mail_log" USING btree ("queued_at");