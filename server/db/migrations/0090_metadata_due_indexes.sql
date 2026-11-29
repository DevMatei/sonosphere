CREATE INDEX "albums_spotify_due" ON "albums" USING btree ("id") WHERE "albums"."image_id" IS NULL AND "albums"."sp_at" IS NULL
        AND ("albums"."cover_at" IS NOT NULL OR ("albums"."mbid" IS NULL AND "albums"."meta_at" IS NOT NULL));--> statement-breakpoint
CREATE INDEX "albums_lastfm_due" ON "albums" USING btree ("id") WHERE "albums"."image_id" IS NULL AND "albums"."lf_at" IS NULL
        AND ("albums"."cover_at" IS NOT NULL OR ("albums"."mbid" IS NULL AND "albums"."meta_at" IS NOT NULL));--> statement-breakpoint
CREATE INDEX "artists_spotify_due" ON "artists" USING btree ("id") WHERE "artists"."image_id" IS NULL AND "artists"."sp_at" IS NULL AND "artists"."meta_at" IS NOT NULL
        AND ("artists"."mbid" IS NULL OR "artists"."wd_at" IS NOT NULL);--> statement-breakpoint
CREATE INDEX "tracks_spotify_due" ON "tracks" USING btree ("id") WHERE "tracks"."sp_at" IS NULL AND "tracks"."meta_at" IS NOT NULL AND ("tracks"."album_id" IS NULL OR "tracks"."duration" = 0);--> statement-breakpoint
CREATE INDEX "tracks_lastfm_due" ON "tracks" USING btree ("id") WHERE "tracks"."lf_at" IS NULL AND "tracks"."meta_at" IS NOT NULL AND ("tracks"."album_id" IS NULL OR "tracks"."duration" = 0);