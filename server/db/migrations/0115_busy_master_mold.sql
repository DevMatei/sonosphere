CREATE INDEX "changelog_posts_body_trgm" ON "changelog_posts" USING gin ("body" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "users_about_trgm" ON "users" USING gin ("about" gin_trgm_ops);