CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;--> statement-breakpoint
CREATE INDEX "events_venue_trgm" ON "events" USING gin ("venue" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "events_city_trgm" ON "events" USING gin ("city" gin_trgm_ops);