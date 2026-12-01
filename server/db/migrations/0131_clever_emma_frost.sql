CREATE INDEX "dm_threads_requester" ON "dm_threads" USING btree ("requester_id","created_at");--> statement-breakpoint
CREATE INDEX "journals_body_trgm" ON "journals" USING gin ("body" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "playlist_tracks_track" ON "playlist_tracks" USING btree ("track_id");--> statement-breakpoint
CREATE INDEX "shouts_body_trgm" ON "shouts" USING gin ("body" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "taggings_user_item" ON "taggings" USING btree ("user_id","item_type","item_id");--> statement-breakpoint
CREATE INDEX "tags_popular" ON "tags" USING btree ("use_count" DESC NULLS LAST,"name");--> statement-breakpoint
CREATE INDEX "wikis_content_trgm" ON "wikis" USING gin ("content" gin_trgm_ops);