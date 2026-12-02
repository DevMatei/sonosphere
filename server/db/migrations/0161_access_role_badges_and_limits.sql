ALTER TABLE "access_roles" ADD COLUMN "badge_id" integer;--> statement-breakpoint
ALTER TABLE "access_roles" ADD COLUMN "tag_limit" integer;--> statement-breakpoint
ALTER TABLE "access_roles" ADD COLUMN "image_limit" integer;--> statement-breakpoint
ALTER TABLE "access_roles" ADD CONSTRAINT "access_roles_badge_id_user_labels_id_fk" FOREIGN KEY ("badge_id") REFERENCES "public"."user_labels"("id") ON DELETE set null ON UPDATE no action;