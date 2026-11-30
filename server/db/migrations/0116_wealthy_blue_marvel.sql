ALTER TABLE "users" ADD COLUMN "unread_notifications" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE "users"
SET "unread_notifications" = counts.n
FROM (SELECT "user_id", count(*) AS n FROM "notifications" WHERE NOT "read" GROUP BY "user_id") AS counts
WHERE "users"."id" = counts."user_id";--> statement-breakpoint
CREATE FUNCTION sync_notification_unread() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE users
    SET unread_notifications = users.unread_notifications + counts.n
    FROM (SELECT user_id, count(*) AS n FROM changed WHERE NOT read GROUP BY user_id) AS counts
    WHERE users.id = counts.user_id;
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE users
    SET unread_notifications = greatest(0, users.unread_notifications - counts.n)
    FROM (SELECT user_id, count(*) AS n FROM changed WHERE NOT read GROUP BY user_id) AS counts
    WHERE users.id = counts.user_id;
  ELSE
    UPDATE users
    SET unread_notifications = greatest(0, users.unread_notifications + counts.delta)
    FROM (
      SELECT changed.user_id, sum(CASE WHEN updated.read THEN -1 ELSE 1 END) AS delta
      FROM changed
      JOIN updated ON updated.id = changed.id
      WHERE changed.read IS DISTINCT FROM updated.read
      GROUP BY changed.user_id
    ) AS counts
    WHERE users.id = counts.user_id;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER notifications_unread_insert
AFTER INSERT ON notifications REFERENCING NEW TABLE AS changed
FOR EACH STATEMENT EXECUTE FUNCTION sync_notification_unread();--> statement-breakpoint
CREATE TRIGGER notifications_unread_delete
AFTER DELETE ON notifications REFERENCING OLD TABLE AS changed
FOR EACH STATEMENT EXECUTE FUNCTION sync_notification_unread();--> statement-breakpoint
CREATE TRIGGER notifications_unread_read
AFTER UPDATE OF read ON notifications REFERENCING OLD TABLE AS changed NEW TABLE AS updated
FOR EACH STATEMENT EXECUTE FUNCTION sync_notification_unread();
