CREATE OR REPLACE FUNCTION scrobble_tally_bulk_drop() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM deleted_scrobbles) THEN RETURN NULL; END IF;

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
  DELETE FROM user_artists AS tally
  USING (
    SELECT user_id, artist_id FROM deleted_scrobbles
    UNION
    SELECT d.user_id, c.artist_id FROM deleted_scrobbles AS d JOIN track_artists AS c ON c.track_id = d.track_id
  ) AS gone
  WHERE tally.user_id = gone.user_id AND tally.artist_id = gone.artist_id AND tally.plays <= 0;

  UPDATE user_albums AS tally SET plays = tally.plays - gone.plays
  FROM (SELECT user_id, album_id, count(*) AS plays FROM deleted_scrobbles WHERE album_id IS NOT NULL GROUP BY user_id, album_id) AS gone
  WHERE tally.user_id = gone.user_id AND tally.album_id = gone.album_id;
  DELETE FROM user_albums AS tally
  USING (SELECT DISTINCT user_id, album_id FROM deleted_scrobbles WHERE album_id IS NOT NULL) AS gone
  WHERE tally.user_id = gone.user_id AND tally.album_id = gone.album_id AND tally.plays <= 0;

  UPDATE user_tracks AS tally SET plays = tally.plays - gone.plays
  FROM (SELECT user_id, track_id, count(*) AS plays FROM deleted_scrobbles GROUP BY user_id, track_id) AS gone
  WHERE tally.user_id = gone.user_id AND tally.track_id = gone.track_id;
  DELETE FROM user_tracks AS tally
  USING (SELECT DISTINCT user_id, track_id FROM deleted_scrobbles) AS gone
  WHERE tally.user_id = gone.user_id AND tally.track_id = gone.track_id AND tally.plays <= 0;
  RETURN NULL;
END $$;
