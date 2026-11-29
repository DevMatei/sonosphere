CREATE INDEX "albums_title_trgm" ON "albums" USING gin ("title_norm" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "artists_name_trgm" ON "artists" USING gin ("name_norm" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "tags_name_trgm" ON "tags" USING gin ("name_norm" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "tracks_title_trgm" ON "tracks" USING gin ("title_norm" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "users_username_trgm" ON "users" USING gin ("username_norm" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "users_realname_trgm" ON "users" USING gin (lower("realname") gin_trgm_ops);