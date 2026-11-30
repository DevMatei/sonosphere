ALTER TABLE "playlists" ADD COLUMN "track_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
LOCK TABLE "playlist_tracks" IN SHARE MODE;--> statement-breakpoint
UPDATE "playlists"
SET "track_count" = counts.total
FROM (SELECT "playlist_id", count(*)::int AS total FROM "playlist_tracks" GROUP BY "playlist_id") AS counts
WHERE "playlists"."id" = counts."playlist_id";--> statement-breakpoint
CREATE FUNCTION sync_playlist_track_count() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    UPDATE playlists SET track_count = 0 WHERE track_count <> 0;
  ELSIF TG_OP = 'INSERT' THEN
    UPDATE playlists p SET track_count = track_count + d.n
    FROM (SELECT playlist_id, count(*) AS n FROM new_playlist_tracks GROUP BY playlist_id) d
    WHERE p.id = d.playlist_id;
  ELSE
    UPDATE playlists p SET track_count = track_count - d.n
    FROM (SELECT playlist_id, count(*) AS n FROM old_playlist_tracks GROUP BY playlist_id) d
    WHERE p.id = d.playlist_id;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER playlist_tracks_count_insert
AFTER INSERT ON playlist_tracks
REFERENCING NEW TABLE AS new_playlist_tracks
FOR EACH STATEMENT EXECUTE FUNCTION sync_playlist_track_count();--> statement-breakpoint
CREATE TRIGGER playlist_tracks_count_delete
AFTER DELETE ON playlist_tracks
REFERENCING OLD TABLE AS old_playlist_tracks
FOR EACH STATEMENT EXECUTE FUNCTION sync_playlist_track_count();--> statement-breakpoint
CREATE TRIGGER playlist_tracks_count_truncate
AFTER TRUNCATE ON playlist_tracks
FOR EACH STATEMENT EXECUTE FUNCTION sync_playlist_track_count();
