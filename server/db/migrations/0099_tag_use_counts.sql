LOCK TABLE taggings IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
ALTER TABLE "tags" ADD COLUMN "use_count" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE tags
SET use_count = counts.total
FROM (SELECT tag_id, count(*) AS total FROM taggings GROUP BY tag_id) AS counts
WHERE tags.id = counts.tag_id;--> statement-breakpoint
CREATE FUNCTION sync_tag_use_count() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    UPDATE tags SET use_count = 0 WHERE use_count <> 0;
  ELSIF TG_OP = 'INSERT' THEN
    UPDATE tags SET use_count = use_count + 1 WHERE id = NEW.tag_id;
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE tags SET use_count = use_count - 1 WHERE id = OLD.tag_id;
  ELSIF OLD.tag_id IS DISTINCT FROM NEW.tag_id THEN
    PERFORM id FROM tags WHERE id IN (OLD.tag_id, NEW.tag_id) ORDER BY id FOR NO KEY UPDATE;
    UPDATE tags
    SET use_count = use_count + CASE WHEN id = NEW.tag_id THEN 1 ELSE -1 END
    WHERE id IN (OLD.tag_id, NEW.tag_id);
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER taggings_use_count
AFTER INSERT OR DELETE OR UPDATE OF tag_id ON taggings
FOR EACH ROW EXECUTE FUNCTION sync_tag_use_count();--> statement-breakpoint
CREATE TRIGGER taggings_use_count_truncate
AFTER TRUNCATE ON taggings
FOR EACH STATEMENT EXECUTE FUNCTION sync_tag_use_count();
