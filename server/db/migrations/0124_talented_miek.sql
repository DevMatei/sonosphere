ALTER TABLE "tags" ADD COLUMN "taggers" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE "tags"
SET "taggers" = counts.total
FROM (SELECT "tag_id", count(DISTINCT "user_id") AS total FROM "taggings" GROUP BY "tag_id") AS counts
WHERE "tags"."id" = counts."tag_id";--> statement-breakpoint
CREATE OR REPLACE FUNCTION sync_tag_use_count() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    UPDATE tags SET use_count = 0, taggers = 0 WHERE use_count <> 0 OR taggers <> 0;
  ELSIF TG_OP = 'INSERT' THEN
    PERFORM pg_advisory_xact_lock(727009, NEW.tag_id);
    UPDATE tags SET use_count = use_count + 1,
      taggers = taggers + CASE WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM taggings WHERE tag_id = NEW.tag_id AND user_id = NEW.user_id AND ctid <> NEW.ctid
      ) THEN 1 ELSE 0 END
    WHERE id = NEW.tag_id;
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM pg_advisory_xact_lock(727009, OLD.tag_id);
    UPDATE tags SET use_count = use_count - 1,
      taggers = taggers - CASE WHEN OLD.user_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM taggings WHERE tag_id = OLD.tag_id AND user_id = OLD.user_id
      ) THEN 1 ELSE 0 END
    WHERE id = OLD.tag_id;
  ELSIF OLD.tag_id IS DISTINCT FROM NEW.tag_id THEN
    PERFORM pg_advisory_xact_lock(727009, LEAST(OLD.tag_id, NEW.tag_id));
    PERFORM pg_advisory_xact_lock(727009, GREATEST(OLD.tag_id, NEW.tag_id));
    UPDATE tags
    SET use_count = use_count + CASE WHEN id = NEW.tag_id THEN 1 ELSE -1 END,
      taggers = taggers
        + CASE WHEN id = NEW.tag_id AND NEW.user_id IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM taggings WHERE tag_id = NEW.tag_id AND user_id = NEW.user_id AND ctid <> NEW.ctid
          ) THEN 1 ELSE 0 END
        - CASE WHEN id = OLD.tag_id AND OLD.user_id IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM taggings WHERE tag_id = OLD.tag_id AND user_id = OLD.user_id
          ) THEN 1 ELSE 0 END
    WHERE id IN (OLD.tag_id, NEW.tag_id);
  END IF;
  RETURN NULL;
END;
$$;
