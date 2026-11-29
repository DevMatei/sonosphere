ALTER TABLE "mail_log" ALTER COLUMN "sent_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mail_log" ADD COLUMN "queued_at" integer;--> statement-breakpoint
UPDATE "mail_log" SET "queued_at" = "sent_at", "sent_at" = "delivered_at";--> statement-breakpoint
ALTER TABLE "mail_log" ALTER COLUMN "queued_at" SET NOT NULL;--> statement-breakpoint
UPDATE "outbox" SET "message_id" = gen_random_uuid() WHERE "message_id" IS NULL;--> statement-breakpoint
ALTER TABLE "outbox" ALTER COLUMN "message_id" SET DEFAULT gen_random_uuid();--> statement-breakpoint
ALTER TABLE "outbox" ALTER COLUMN "message_id" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "mail_log_queued" ON "mail_log" USING btree ("queued_at");