LOCK TABLE catalogue_image_votes IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
ALTER TABLE "catalogue_images" ADD COLUMN "score" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "catalogue_images" ADD COLUMN "up" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "catalogue_images" ADD COLUMN "down" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE catalogue_images AS entry
SET score = totals.score, up = totals.up, down = totals.down
FROM (
  SELECT entry_id, sum(value) AS score,
         count(*) FILTER (WHERE value = 1) AS up,
         count(*) FILTER (WHERE value = -1) AS down
  FROM catalogue_image_votes
  GROUP BY entry_id
) AS totals
WHERE entry.id = totals.entry_id;--> statement-breakpoint
CREATE FUNCTION sync_catalogue_image_vote_counts() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  previous_entry integer;
  previous_value integer := 0;
  next_entry integer;
  next_value integer := 0;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    UPDATE catalogue_images SET score = 0, up = 0, down = 0
    WHERE score <> 0 OR up <> 0 OR down <> 0;
    RETURN NULL;
  END IF;

  IF TG_OP <> 'INSERT' THEN
    previous_entry := OLD.entry_id;
    previous_value := OLD.value;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    next_entry := NEW.entry_id;
    next_value := NEW.value;
  END IF;
  IF previous_entry = next_entry THEN
    IF previous_value <> next_value THEN
      UPDATE catalogue_images
      SET score = score + next_value - previous_value,
          up = up + (next_value = 1)::int - (previous_value = 1)::int,
          down = down + (next_value = -1)::int - (previous_value = -1)::int
      WHERE id = next_entry;
    END IF;
    RETURN NULL;
  END IF;

  IF previous_entry IS NOT NULL AND next_entry IS NOT NULL THEN
    PERFORM id FROM catalogue_images
    WHERE id IN (previous_entry, next_entry) ORDER BY id FOR NO KEY UPDATE;
  END IF;
  UPDATE catalogue_images AS entry
  SET score = entry.score + delta.value,
      up = entry.up + delta.up,
      down = entry.down + delta.down
  FROM (VALUES
    (previous_entry, -previous_value, -((previous_value = 1)::int), -((previous_value = -1)::int)),
    (next_entry, next_value, (next_value = 1)::int, (next_value = -1)::int)
  ) AS delta(id, value, up, down)
  WHERE entry.id = delta.id;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER catalogue_image_vote_counts
AFTER INSERT OR DELETE OR UPDATE OF entry_id, value ON catalogue_image_votes
FOR EACH ROW EXECUTE FUNCTION sync_catalogue_image_vote_counts();--> statement-breakpoint
CREATE TRIGGER catalogue_image_vote_counts_truncate
AFTER TRUNCATE ON catalogue_image_votes
FOR EACH STATEMENT EXECUTE FUNCTION sync_catalogue_image_vote_counts();
