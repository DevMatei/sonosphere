LOCK TABLE images IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
CREATE TABLE "user_image_storage" (
	"user_id" integer PRIMARY KEY NOT NULL,
	"used" bigint NOT NULL
);
--> statement-breakpoint
INSERT INTO user_image_storage (user_id, used)
SELECT uploader_id, SUM(size)
FROM images
WHERE uploader_id IS NOT NULL
GROUP BY uploader_id;--> statement-breakpoint

CREATE FUNCTION sync_user_image_storage() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  old_uploader integer;
  old_size bigint;
  new_uploader integer;
  new_size bigint;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    DELETE FROM user_image_storage;
    RETURN NULL;
  END IF;

  IF TG_OP <> 'INSERT' THEN
    old_uploader := OLD.uploader_id;
    old_size := OLD.size;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    new_uploader := NEW.uploader_id;
    new_size := NEW.size;
  END IF;

  INSERT INTO user_image_storage (user_id, used)
  SELECT uploader, SUM(delta)
  FROM (VALUES (old_uploader, -old_size), (new_uploader, new_size)) AS changes(uploader, delta)
  WHERE uploader IS NOT NULL
  GROUP BY uploader
  HAVING SUM(delta) <> 0
  ORDER BY uploader
  ON CONFLICT (user_id) DO UPDATE SET used = user_image_storage.used + EXCLUDED.used;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER images_user_storage
AFTER INSERT OR DELETE OR UPDATE OF uploader_id, size ON images
FOR EACH ROW EXECUTE FUNCTION sync_user_image_storage();--> statement-breakpoint
CREATE TRIGGER images_user_storage_truncate
AFTER TRUNCATE ON images
FOR EACH STATEMENT EXECUTE FUNCTION sync_user_image_storage();
