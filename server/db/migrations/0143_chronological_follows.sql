DROP INDEX "follows_followee";--> statement-breakpoint
CREATE INDEX "follows_following_page" ON "follows" USING btree ("follower_id","created_at" DESC NULLS LAST,"followee_id");--> statement-breakpoint
CREATE INDEX "follows_followee" ON "follows" USING btree ("followee_id","created_at" DESC NULLS LAST,"follower_id");