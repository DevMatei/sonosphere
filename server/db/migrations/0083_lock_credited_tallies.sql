CREATE OR REPLACE FUNCTION scrobble_tally_add(u integer, ar integer, al integer, tr integer) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF ar IS NOT NULL THEN INSERT INTO user_artists (user_id, artist_id, plays) VALUES (u, ar, 1) ON CONFLICT (user_id, artist_id) DO UPDATE SET plays = user_artists.plays + 1; END IF;
  INSERT INTO user_artists (user_id, artist_id, plays) SELECT u, c.artist_id, 1 FROM track_artists c WHERE c.track_id = tr
    ON CONFLICT (user_id, artist_id) DO UPDATE SET plays = user_artists.plays + 1;
  IF al IS NOT NULL THEN INSERT INTO user_albums (user_id, album_id, plays) VALUES (u, al, 1) ON CONFLICT (user_id, album_id) DO UPDATE SET plays = user_albums.plays + 1; END IF;
  IF tr IS NOT NULL THEN INSERT INTO user_tracks (user_id, track_id, plays) VALUES (u, tr, 1) ON CONFLICT (user_id, track_id) DO UPDATE SET plays = user_tracks.plays + 1; END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION scrobble_tally_drop(u integer, ar integer, al integer, tr integer) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  UPDATE user_artists SET plays = plays - 1
    WHERE user_id = u AND (artist_id = ar OR artist_id IN (SELECT artist_id FROM track_artists WHERE track_id = tr));
  DELETE FROM user_artists
    WHERE user_id = u AND plays <= 0 AND (artist_id = ar OR artist_id IN (SELECT artist_id FROM track_artists WHERE track_id = tr));
  UPDATE user_albums SET plays = plays - 1 WHERE user_id = u AND album_id = al;
  DELETE FROM user_albums WHERE user_id = u AND album_id = al AND plays <= 0;
  UPDATE user_tracks SET plays = plays - 1 WHERE user_id = u AND track_id = tr;
  DELETE FROM user_tracks WHERE user_id = u AND track_id = tr AND plays <= 0;
END $$;
--> statement-breakpoint
-- Lock the affected tracks before reading credits or track totals. At READ COMMITTED, the
-- following queries in these volatile trigger functions see transactions that committed while waiting.
CREATE FUNCTION lock_tally_tracks(old_track integer, new_track integer) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(727007, LEAST(old_track, new_track));
  IF old_track <> new_track THEN
    PERFORM pg_advisory_xact_lock(727007, GREATEST(old_track, new_track));
  END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION scrobble_tally() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM lock_tally_tracks(
    CASE WHEN TG_OP <> 'INSERT' THEN OLD.track_id END,
    CASE WHEN TG_OP <> 'DELETE' THEN NEW.track_id END
  );

  IF TG_OP <> 'INSERT' THEN
    PERFORM scrobble_tally_drop(OLD.user_id, OLD.artist_id, OLD.album_id, OLD.track_id);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    PERFORM scrobble_tally_add(NEW.user_id, NEW.artist_id, NEW.album_id, NEW.track_id);
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION scrobble_tally_bulk_drop() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(727007, gone.track_id)
  FROM (SELECT DISTINCT track_id FROM deleted_scrobbles) AS gone
  ORDER BY gone.track_id;

  UPDATE user_artists AS tally SET plays = tally.plays - gone.plays
  FROM (SELECT user_id, artist_id, count(*) AS plays FROM (
      SELECT user_id, artist_id FROM deleted_scrobbles
      UNION ALL
      SELECT d.user_id, c.artist_id FROM deleted_scrobbles AS d JOIN track_artists AS c ON c.track_id = d.track_id
    ) AS p GROUP BY user_id, artist_id) AS gone
  WHERE tally.user_id = gone.user_id AND tally.artist_id = gone.artist_id;
  DELETE FROM user_artists AS tally WHERE tally.plays <= 0
    AND (EXISTS (SELECT 1 FROM deleted_scrobbles AS gone WHERE gone.user_id = tally.user_id AND gone.artist_id = tally.artist_id)
      OR EXISTS (SELECT 1 FROM deleted_scrobbles AS gone JOIN track_artists AS c ON c.track_id = gone.track_id
                 WHERE gone.user_id = tally.user_id AND c.artist_id = tally.artist_id));

  UPDATE user_albums AS tally SET plays = tally.plays - gone.plays
  FROM (SELECT user_id, album_id, count(*) AS plays FROM deleted_scrobbles WHERE album_id IS NOT NULL GROUP BY user_id, album_id) AS gone
  WHERE tally.user_id = gone.user_id AND tally.album_id = gone.album_id;
  DELETE FROM user_albums AS tally WHERE tally.plays <= 0
    AND EXISTS (SELECT 1 FROM deleted_scrobbles AS gone WHERE gone.user_id = tally.user_id AND gone.album_id = tally.album_id);

  UPDATE user_tracks AS tally SET plays = tally.plays - gone.plays
  FROM (SELECT user_id, track_id, count(*) AS plays FROM deleted_scrobbles GROUP BY user_id, track_id) AS gone
  WHERE tally.user_id = gone.user_id AND tally.track_id = gone.track_id;
  DELETE FROM user_tracks AS tally WHERE tally.plays <= 0
    AND EXISTS (SELECT 1 FROM deleted_scrobbles AS gone WHERE gone.user_id = tally.user_id AND gone.track_id = tally.track_id);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION track_artist_tally() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM lock_tally_tracks(
    CASE WHEN TG_OP <> 'INSERT' THEN OLD.track_id END,
    CASE WHEN TG_OP <> 'DELETE' THEN NEW.track_id END
  );

  IF TG_OP IN ('DELETE', 'UPDATE') THEN
    UPDATE user_artists AS tally SET plays = tally.plays - t.plays FROM user_tracks AS t
    WHERE t.track_id = OLD.track_id AND tally.user_id = t.user_id AND tally.artist_id = OLD.artist_id;
    DELETE FROM user_artists AS tally WHERE tally.artist_id = OLD.artist_id AND tally.plays <= 0
      AND tally.user_id IN (SELECT user_id FROM user_tracks WHERE track_id = OLD.track_id);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    INSERT INTO user_artists (user_id, artist_id, plays) SELECT t.user_id, NEW.artist_id, t.plays FROM user_tracks AS t WHERE t.track_id = NEW.track_id
      ON CONFLICT (user_id, artist_id) DO UPDATE SET plays = user_artists.plays + EXCLUDED.plays;
  END IF;
  RETURN NULL;
END $$;
