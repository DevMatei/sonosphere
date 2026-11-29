CREATE INDEX "album_tracks_track" ON "album_tracks" USING btree ("track_id");--> statement-breakpoint
CREATE INDEX "similar_artists_similar" ON "similar_artists" USING btree ("similar_id");--> statement-breakpoint
CREATE INDEX "tracks_album" ON "tracks" USING btree ("album_id");