DROP INDEX "scrobbles_time";--> statement-breakpoint
CREATE INDEX "scrobbles_time" ON "scrobbles" USING btree ("played_at","id");