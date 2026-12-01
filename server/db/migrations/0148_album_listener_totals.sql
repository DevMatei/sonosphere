LOCK TABLE user_albums IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
ALTER TABLE "albums" ADD COLUMN "local_listeners" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE albums SET local_listeners = totals.listeners
FROM (SELECT album_id, count(*) AS listeners FROM user_albums GROUP BY album_id) AS totals
WHERE albums.id = totals.album_id;--> statement-breakpoint
CREATE FUNCTION sync_album_listener_totals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    UPDATE albums SET local_listeners = 0 WHERE local_listeners <> 0;
  ELSIF TG_OP = 'INSERT' THEN
    UPDATE albums SET local_listeners = local_listeners + 1 WHERE id = NEW.album_id;
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE albums SET local_listeners = local_listeners - 1 WHERE id = OLD.album_id;
  ELSIF OLD.album_id <> NEW.album_id THEN
    PERFORM id FROM albums WHERE id IN (OLD.album_id, NEW.album_id) ORDER BY id FOR NO KEY UPDATE;
    UPDATE albums SET local_listeners = local_listeners + CASE WHEN id = NEW.album_id THEN 1 ELSE -1 END
    WHERE id IN (OLD.album_id, NEW.album_id);
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER user_albums_listener_totals
AFTER INSERT OR DELETE OR UPDATE OF album_id ON user_albums
FOR EACH ROW EXECUTE FUNCTION sync_album_listener_totals();--> statement-breakpoint
CREATE TRIGGER user_albums_listener_totals_truncate
AFTER TRUNCATE ON user_albums
FOR EACH STATEMENT EXECUTE FUNCTION sync_album_listener_totals();
