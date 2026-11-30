DROP INDEX "loved_tracks_track_idx";--> statement-breakpoint
CREATE INDEX "loved_tracks_track_time" ON "loved_tracks" USING btree ("track_id","created_at");