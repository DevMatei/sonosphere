ALTER TABLE "dm_messages" ADD COLUMN "links" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
UPDATE "dm_messages" AS m SET "links" = COALESCE((
  SELECT array_agg(DISTINCT regexp_replace(x.url[1], '[.,;:!?)\]}'']+$', ''))
  FROM regexp_matches(m."body", 'https?://[^[:space:]<>"'']+', 'g') AS x(url)
), '{}'::text[]);--> statement-breakpoint
CREATE INDEX "dm_messages_links" ON "dm_messages" USING gin ("links");
