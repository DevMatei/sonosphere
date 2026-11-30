DROP INDEX "scrobbles_user_time";--> statement-breakpoint
CREATE INDEX "scrobbles_user_time" ON "scrobbles" USING btree ("user_id","played_at","id");