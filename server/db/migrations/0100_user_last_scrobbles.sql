CREATE TABLE "user_last_scrobbles" (
	"user_id" integer PRIMARY KEY NOT NULL,
	"scrobble_id" integer NOT NULL,
	"track_id" integer NOT NULL,
	"artist_id" integer NOT NULL,
	"played_at" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_last_scrobbles" ADD CONSTRAINT "user_last_scrobbles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
LOCK TABLE scrobbles IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
INSERT INTO user_last_scrobbles (user_id, scrobble_id, track_id, artist_id, played_at)
SELECT DISTINCT ON (user_id) user_id, id, track_id, artist_id, played_at
FROM scrobbles
ORDER BY user_id, played_at DESC, id DESC;
--> statement-breakpoint
CREATE FUNCTION refresh_user_last_scrobbles() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  affected integer[];
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    DELETE FROM user_last_scrobbles;
    RETURN NULL;
  ELSIF TG_OP = 'INSERT' THEN
    affected := ARRAY(SELECT DISTINCT user_id FROM new_scrobbles);
  ELSIF TG_OP = 'DELETE' THEN
    affected := ARRAY(SELECT DISTINCT user_id FROM old_scrobbles);
  ELSE
    affected := ARRAY(
      SELECT user_id FROM old_scrobbles
      UNION
      SELECT user_id FROM new_scrobbles
    );
  END IF;

  -- Serialize refreshes and take a fresh snapshot after any concurrent writer commits.
  PERFORM pg_advisory_xact_lock(727008, uid)
  FROM unnest(affected) AS affected_user(uid)
  ORDER BY uid;

  WITH latest AS MATERIALIZED (
    SELECT s.user_id, s.id, s.track_id, s.artist_id, s.played_at
    FROM unnest(affected) AS affected_user(uid)
    CROSS JOIN LATERAL (
      SELECT user_id, id, track_id, artist_id, played_at
      FROM scrobbles
      WHERE user_id = uid
      ORDER BY played_at DESC, id DESC
      LIMIT 1
    ) AS s
  ), removed AS (
    DELETE FROM user_last_scrobbles AS cached
    WHERE cached.user_id = ANY(affected)
      AND NOT EXISTS (SELECT 1 FROM latest WHERE latest.user_id = cached.user_id)
  )
  INSERT INTO user_last_scrobbles AS cached (user_id, scrobble_id, track_id, artist_id, played_at)
  SELECT user_id, id, track_id, artist_id, played_at FROM latest
  ON CONFLICT (user_id) DO UPDATE SET
    scrobble_id = EXCLUDED.scrobble_id,
    track_id = EXCLUDED.track_id,
    artist_id = EXCLUDED.artist_id,
    played_at = EXCLUDED.played_at
  WHERE (cached.scrobble_id, cached.track_id, cached.artist_id, cached.played_at)
    IS DISTINCT FROM (EXCLUDED.scrobble_id, EXCLUDED.track_id, EXCLUDED.artist_id, EXCLUDED.played_at);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER scrobbles_z_last_insert AFTER INSERT ON scrobbles
REFERENCING NEW TABLE AS new_scrobbles FOR EACH STATEMENT EXECUTE FUNCTION refresh_user_last_scrobbles();
--> statement-breakpoint
CREATE TRIGGER scrobbles_z_last_update AFTER UPDATE ON scrobbles
REFERENCING OLD TABLE AS old_scrobbles NEW TABLE AS new_scrobbles
FOR EACH STATEMENT EXECUTE FUNCTION refresh_user_last_scrobbles();
--> statement-breakpoint
CREATE TRIGGER scrobbles_z_last_delete AFTER DELETE ON scrobbles
REFERENCING OLD TABLE AS old_scrobbles FOR EACH STATEMENT EXECUTE FUNCTION refresh_user_last_scrobbles();
--> statement-breakpoint
CREATE TRIGGER scrobbles_z_last_truncate AFTER TRUNCATE ON scrobbles
FOR EACH STATEMENT EXECUTE FUNCTION refresh_user_last_scrobbles();
