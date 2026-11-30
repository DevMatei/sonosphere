LOCK TABLE user_artists IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
ALTER TABLE "artists" ADD COLUMN "local_listeners" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE artists
SET local_listeners = counts.total
FROM (SELECT artist_id, count(*) AS total FROM user_artists GROUP BY artist_id) AS counts
WHERE artists.id = counts.artist_id;--> statement-breakpoint
CREATE FUNCTION sync_artist_listener_count() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    UPDATE artists SET local_listeners = 0 WHERE local_listeners <> 0;
  ELSE
    PERFORM id FROM artists
    WHERE id IN (SELECT artist_id FROM changed_listeners)
    ORDER BY id FOR NO KEY UPDATE;

    UPDATE artists
    SET local_listeners = local_listeners + counts.delta
    FROM (
      SELECT artist_id, count(*) * CASE WHEN TG_OP = 'INSERT' THEN 1 ELSE -1 END AS delta
      FROM changed_listeners GROUP BY artist_id
    ) AS counts
    WHERE artists.id = counts.artist_id;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER user_artists_listener_insert
AFTER INSERT ON user_artists REFERENCING NEW TABLE AS changed_listeners
FOR EACH STATEMENT EXECUTE FUNCTION sync_artist_listener_count();--> statement-breakpoint
CREATE TRIGGER user_artists_listener_delete
AFTER DELETE ON user_artists REFERENCING OLD TABLE AS changed_listeners
FOR EACH STATEMENT EXECUTE FUNCTION sync_artist_listener_count();--> statement-breakpoint
CREATE TRIGGER user_artists_listener_truncate
AFTER TRUNCATE ON user_artists
FOR EACH STATEMENT EXECUTE FUNCTION sync_artist_listener_count();--> statement-breakpoint
CREATE FUNCTION move_artist_listener_count() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM id FROM artists WHERE id IN (OLD.artist_id, NEW.artist_id) ORDER BY id FOR NO KEY UPDATE;
  UPDATE artists
  SET local_listeners = local_listeners + CASE WHEN id = NEW.artist_id THEN 1 ELSE -1 END
  WHERE id IN (OLD.artist_id, NEW.artist_id);
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER user_artists_listener_move
AFTER UPDATE OF artist_id ON user_artists
FOR EACH ROW WHEN (OLD.artist_id IS DISTINCT FROM NEW.artist_id)
EXECUTE FUNCTION move_artist_listener_count();
