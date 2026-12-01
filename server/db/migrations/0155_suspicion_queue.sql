CREATE TABLE "suspicion_queue" (
	"scrobble_id" integer PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"played_at" integer NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_at" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "suspicion_queue" ADD CONSTRAINT "suspicion_queue_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "suspicion_queue_due" ON "suspicion_queue" USING btree ("next_at","user_id");