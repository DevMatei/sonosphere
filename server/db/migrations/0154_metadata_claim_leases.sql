ALTER TABLE "albums" ADD COLUMN "meta_claimed_at" integer;--> statement-breakpoint
ALTER TABLE "artists" ADD COLUMN "meta_claimed_at" integer;--> statement-breakpoint
ALTER TABLE "tracks" ADD COLUMN "meta_claimed_at" integer;