CREATE TABLE "scrobble_receipt_rows" (
	"receipt_id" text NOT NULL,
	"scrobble_id" integer NOT NULL,
	"original" jsonb NOT NULL,
	"edited_version" text,
	CONSTRAINT "scrobble_receipt_rows_receipt_id_scrobble_id_pk" PRIMARY KEY("receipt_id","scrobble_id")
);
--> statement-breakpoint
CREATE TABLE "scrobble_receipts" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"expires_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dm_group_members" ADD COLUMN "muted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "dm_threads" ADD COLUMN "lo_muted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "dm_threads" ADD COLUMN "hi_muted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "scrobble_receipt_rows" ADD CONSTRAINT "scrobble_receipt_rows_receipt_id_scrobble_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."scrobble_receipts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scrobble_receipts" ADD CONSTRAINT "scrobble_receipts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "scrobble_receipts_expiry" ON "scrobble_receipts" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "scrobble_receipts_user" ON "scrobble_receipts" USING btree ("user_id");