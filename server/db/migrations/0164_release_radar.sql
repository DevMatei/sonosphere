ALTER TABLE "albums" ADD COLUMN "announced_at" integer;--> statement-breakpoint
ALTER TABLE "artists" ADD COLUMN "discog_at" integer;--> statement-breakpoint
CREATE INDEX "albums_release_date" ON "albums" USING btree ("release_date") WHERE "albums"."release_date" is not null;