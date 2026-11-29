CREATE INDEX "api_sessions_last_used_at_idx" ON "api_sessions" USING btree ("last_used_at");--> statement-breakpoint
CREATE INDEX "api_tokens_created_at_idx" ON "api_tokens" USING btree ("created_at");
