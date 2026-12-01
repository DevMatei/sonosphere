CREATE FUNCTION image_text_refs(text) RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT COALESCE(array_agg(DISTINCT m[1]), '{}'::text[])
  FROM regexp_matches(COALESCE($1, ''), '/api/image/([0-9a-f]{32})', 'g') AS m
$$;--> statement-breakpoint
CREATE INDEX "changelog_posts_body_image_refs" ON "changelog_posts" USING gin (image_text_refs("body"));--> statement-breakpoint
CREATE INDEX "users_about_image_refs" ON "users" USING gin (image_text_refs("about"));
