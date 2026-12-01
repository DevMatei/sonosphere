CREATE TABLE "image_object_deletes" (
	"key" text PRIMARY KEY NOT NULL,
	"next_at" integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX "image_object_deletes_due" ON "image_object_deletes" USING btree ("next_at","key");