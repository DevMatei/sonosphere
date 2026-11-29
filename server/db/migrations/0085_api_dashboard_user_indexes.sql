CREATE INDEX "api_apps_user" ON "api_apps" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "api_sessions_user" ON "api_sessions" USING btree ("user_id");