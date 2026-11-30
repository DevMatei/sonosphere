CREATE TABLE "site_storage" (
	"id" integer PRIMARY KEY NOT NULL,
	"used" bigint DEFAULT 0 NOT NULL
);

--> statement-breakpoint
INSERT INTO "site_storage" ("id", "used") SELECT 1, COALESCE(SUM("size"), 0)::bigint FROM "images";
