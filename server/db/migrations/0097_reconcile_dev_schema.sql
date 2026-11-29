-- Catch up databases that applied main’s migrations before the dev merge.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'mail_log' AND column_name = 'delivered_at'
  ) THEN
    ALTER TABLE "mail_log" ADD COLUMN "delivered_at" integer;
    UPDATE "mail_log" SET "delivered_at" = "sent_at" WHERE "sent_at" IS NOT NULL;
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mail_log_delivered" ON "mail_log" USING btree ("delivered_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "api_apps_user" ON "api_apps" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "api_sessions_user" ON "api_sessions" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "api_sessions_last_used_at_idx" ON "api_sessions" USING btree ("last_used_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "api_tokens_created_at_idx" ON "api_tokens" USING btree ("created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "taggings_user_tag" ON "taggings" USING btree ("user_id","tag_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "albums_spotify_due" ON "albums" USING btree ("id") WHERE "albums"."image_id" IS NULL AND "albums"."sp_at" IS NULL
        AND ("albums"."cover_at" IS NOT NULL OR ("albums"."mbid" IS NULL AND "albums"."meta_at" IS NOT NULL));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "albums_lastfm_due" ON "albums" USING btree ("id") WHERE "albums"."image_id" IS NULL AND "albums"."lf_at" IS NULL
        AND ("albums"."cover_at" IS NOT NULL OR ("albums"."mbid" IS NULL AND "albums"."meta_at" IS NOT NULL));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "artists_spotify_due" ON "artists" USING btree ("id") WHERE "artists"."image_id" IS NULL AND "artists"."sp_at" IS NULL AND "artists"."meta_at" IS NOT NULL
        AND ("artists"."mbid" IS NULL OR "artists"."wd_at" IS NOT NULL);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tracks_spotify_due" ON "tracks" USING btree ("id") WHERE "tracks"."sp_at" IS NULL AND "tracks"."meta_at" IS NOT NULL AND ("tracks"."album_id" IS NULL OR "tracks"."duration" = 0);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tracks_lastfm_due" ON "tracks" USING btree ("id") WHERE "tracks"."lf_at" IS NULL AND "tracks"."meta_at" IS NOT NULL AND ("tracks"."album_id" IS NULL OR "tracks"."duration" = 0);
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "events_venue_trgm" ON "events" USING gin ("venue" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "events_city_trgm" ON "events" USING gin ("city" gin_trgm_ops);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "artist_mbid_conflicts" (
	"artist_id" integer PRIMARY KEY NOT NULL,
	"mbid" text NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'artist_mbid_conflicts_artist_id_artists_id_fk' AND conrelid = 'artist_mbid_conflicts'::regclass) THEN
    ALTER TABLE "artist_mbid_conflicts" ADD CONSTRAINT "artist_mbid_conflicts_artist_id_artists_id_fk" FOREIGN KEY ("artist_id") REFERENCES "public"."artists"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
LOCK TABLE "artists" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
-- Keep the oldest artist ID as the owner and retain the displaced claims for review.
WITH ranked AS (
	SELECT "id", "mbid", row_number() OVER (PARTITION BY "mbid" ORDER BY "id") AS rank
	FROM "artists"
	WHERE "mbid" IS NOT NULL
), archived AS (
	INSERT INTO "artist_mbid_conflicts" ("artist_id", "mbid")
	SELECT "id", "mbid" FROM ranked WHERE rank > 1
	RETURNING "artist_id"
)
UPDATE "artists" SET "mbid" = NULL
FROM archived WHERE "artists"."id" = archived."artist_id";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "artists_mbid_unique" ON "artists" USING btree ("mbid") WHERE "artists"."mbid" IS NOT NULL;
--> statement-breakpoint
DROP INDEX IF EXISTS "artists_mbid";
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "albums_title_trgm" ON "albums" USING gin ("title_norm" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "artists_name_trgm" ON "artists" USING gin ("name_norm" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tags_name_trgm" ON "tags" USING gin ("name_norm" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tracks_title_trgm" ON "tracks" USING gin ("title_norm" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "users_username_trgm" ON "users" USING gin ("username_norm" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "users_realname_trgm" ON "users" USING gin (lower("realname") gin_trgm_ops);
