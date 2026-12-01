CREATE INDEX "albums_artist_child_id" ON "albums" USING btree ("artist_id","id");--> statement-breakpoint
CREATE INDEX "tracks_artist_child_id" ON "tracks" USING btree ("artist_id","id");