CREATE INDEX "event_artists_event_position" ON "event_artists" USING btree ("event_id","position");--> statement-breakpoint
CREATE INDEX "event_attendance_event_status" ON "event_attendance" USING btree ("event_id","status","created_at");--> statement-breakpoint
CREATE INDEX "shouts_author_created" ON "shouts" USING btree ("author_id","created_at");