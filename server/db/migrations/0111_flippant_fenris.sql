LOCK TABLE user_tracks IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
ALTER TABLE "tracks" ADD COLUMN "local_listeners" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "tracks" ADD COLUMN "local_playcount" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE tracks
SET local_listeners = totals.listeners, local_playcount = totals.playcount
FROM (SELECT track_id, count(*) AS listeners, sum(plays) AS playcount FROM user_tracks GROUP BY track_id) AS totals
WHERE tracks.id = totals.track_id;--> statement-breakpoint
CREATE FUNCTION sync_track_search_totals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    UPDATE tracks SET local_listeners = 0, local_playcount = 0
    WHERE local_listeners <> 0 OR local_playcount <> 0;
  ELSIF TG_OP = 'INSERT' THEN
    UPDATE tracks SET local_listeners = local_listeners + 1, local_playcount = local_playcount + NEW.plays
    WHERE id = NEW.track_id;
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE tracks SET local_listeners = local_listeners - 1, local_playcount = local_playcount - OLD.plays
    WHERE id = OLD.track_id;
  ELSIF OLD.track_id <> NEW.track_id THEN
    PERFORM id FROM tracks WHERE id IN (OLD.track_id, NEW.track_id) ORDER BY id FOR NO KEY UPDATE;
    UPDATE tracks
    SET local_listeners = local_listeners + CASE WHEN id = NEW.track_id THEN 1 ELSE -1 END,
        local_playcount = local_playcount + CASE WHEN id = NEW.track_id THEN NEW.plays::bigint ELSE -OLD.plays::bigint END
    WHERE id IN (OLD.track_id, NEW.track_id);
  ELSIF OLD.plays <> NEW.plays THEN
    UPDATE tracks SET local_playcount = local_playcount + NEW.plays::bigint - OLD.plays
    WHERE id = NEW.track_id;
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER user_tracks_search_totals
AFTER INSERT OR DELETE OR UPDATE OF track_id, plays ON user_tracks
FOR EACH ROW EXECUTE FUNCTION sync_track_search_totals();--> statement-breakpoint
CREATE TRIGGER user_tracks_search_totals_truncate
AFTER TRUNCATE ON user_tracks
FOR EACH STATEMENT EXECUTE FUNCTION sync_track_search_totals();
