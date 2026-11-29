DROP INDEX "audit_time";--> statement-breakpoint
CREATE INDEX "audit_time" ON "audit_log" USING btree ("created_at" DESC NULLS LAST,"id" DESC NULLS LAST);