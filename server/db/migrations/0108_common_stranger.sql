ALTER TABLE "notifications" ADD COLUMN "owner_id" integer;--> statement-breakpoint
WITH legacy AS (
  SELECT "id", CASE WHEN "data" IS JSON OBJECT THEN "data"::jsonb END AS payload
  FROM "notifications"
)
UPDATE "notifications" AS n
SET "owner_id" = u."id", "data" = (legacy.payload - 'ownerId')::text
FROM legacy
LEFT JOIN "users" AS u ON u."id" = CASE
  WHEN pg_input_is_valid(legacy.payload->>'ownerId', 'integer') THEN (legacy.payload->>'ownerId')::integer
END
WHERE n."id" = legacy."id" AND legacy.payload ? 'ownerId';--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notifications_owner" ON "notifications" USING btree ("owner_id") WHERE "notifications"."owner_id" is not null;
