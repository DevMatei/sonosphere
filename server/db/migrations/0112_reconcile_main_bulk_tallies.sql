CREATE INDEX IF NOT EXISTS "blocks_blocked" ON "blocks" USING btree ("blocked_id");
--> statement-breakpoint
-- Aggregate inserted plays once per statement instead of upserting three tallies per row.
CREATE OR REPLACE FUNCTION scrobble_tally_bulk_add() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(727007, added.track_id)
  FROM (SELECT DISTINCT track_id FROM added_scrobbles WHERE track_id IS NOT NULL) AS added
  ORDER BY added.track_id;

  INSERT INTO user_artists (user_id, artist_id, plays)
  SELECT user_id, artist_id, count(*) FROM (
      SELECT user_id, artist_id FROM added_scrobbles WHERE artist_id IS NOT NULL
      UNION ALL
      SELECT a.user_id, c.artist_id FROM added_scrobbles AS a JOIN track_artists AS c ON c.track_id = a.track_id
    ) AS p GROUP BY user_id, artist_id
  ON CONFLICT (user_id, artist_id) DO UPDATE SET plays = user_artists.plays + EXCLUDED.plays;

  INSERT INTO user_albums (user_id, album_id, plays)
  SELECT user_id, album_id, count(*) FROM added_scrobbles WHERE album_id IS NOT NULL GROUP BY user_id, album_id
  ON CONFLICT (user_id, album_id) DO UPDATE SET plays = user_albums.plays + EXCLUDED.plays;

  INSERT INTO user_tracks (user_id, track_id, plays)
  SELECT user_id, track_id, count(*) FROM added_scrobbles WHERE track_id IS NOT NULL GROUP BY user_id, track_id
  ON CONFLICT (user_id, track_id) DO UPDATE SET plays = user_tracks.plays + EXCLUDED.plays;
  RETURN NULL;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS scrobbles_tally_ai ON scrobbles;
--> statement-breakpoint
CREATE TRIGGER scrobbles_tally_ai AFTER INSERT ON scrobbles
REFERENCING NEW TABLE AS added_scrobbles
FOR EACH STATEMENT EXECUTE FUNCTION scrobble_tally_bulk_add();
