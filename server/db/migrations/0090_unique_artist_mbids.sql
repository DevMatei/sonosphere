CREATE TABLE "artist_mbid_conflicts" (
	"artist_id" integer PRIMARY KEY NOT NULL,
	"mbid" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "artist_mbid_conflicts" ADD CONSTRAINT "artist_mbid_conflicts_artist_id_artists_id_fk" FOREIGN KEY ("artist_id") REFERENCES "public"."artists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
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
CREATE UNIQUE INDEX "artists_mbid_unique" ON "artists" USING btree ("mbid") WHERE "artists"."mbid" IS NOT NULL;
--> statement-breakpoint
DROP INDEX "artists_mbid";
