DELETE FROM "reports" r USING "reports" newer
WHERE r."status" = 'open' AND newer."status" = 'open'
  AND r."reporter_id" = newer."reporter_id" AND r."target_type" = newer."target_type" AND r."target_id" = newer."target_id"
  AND r."id" < newer."id";--> statement-breakpoint
CREATE UNIQUE INDEX "reports_open_by_reporter" ON "reports" USING btree ("reporter_id","target_type","target_id") WHERE "reports"."status" = 'open';
