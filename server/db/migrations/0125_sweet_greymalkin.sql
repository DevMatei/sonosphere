CREATE INDEX "audit_actor_lower" ON "audit_log" USING btree (lower("actor_name"));--> statement-breakpoint
CREATE INDEX "audit_target_lower" ON "audit_log" USING btree (lower("target_label"));--> statement-breakpoint
CREATE INDEX "audit_target_trgm" ON "audit_log" USING gin ("target_label" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "audit_note_trgm" ON "audit_log" USING gin ("note" gin_trgm_ops);