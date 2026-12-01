DROP INDEX "taggings_user_tag";--> statement-breakpoint
CREATE INDEX "taggings_user_tag" ON "taggings" USING btree ("user_id","tag_id","created_at" DESC NULLS LAST,"item_type","item_id");