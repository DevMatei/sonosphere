ALTER TABLE "mail_log" ADD COLUMN "delivered_at" integer;--> statement-breakpoint
ALTER TABLE "outbox" ADD COLUMN "token" text;--> statement-breakpoint
CREATE INDEX "mail_log_delivered" ON "mail_log" USING btree ("delivered_at");