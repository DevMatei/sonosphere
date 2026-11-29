CREATE TABLE "invite_tokens" (
	"hash" text PRIMARY KEY NOT NULL,
	"inviter_id" integer NOT NULL,
	"expires_at" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "invite_tokens" ADD CONSTRAINT "invite_tokens_inviter_id_users_id_fk" FOREIGN KEY ("inviter_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invite_tokens_expiry" ON "invite_tokens" USING btree ("expires_at");