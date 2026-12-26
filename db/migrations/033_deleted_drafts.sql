-- A sponsor can delete a draft. What was written in it and its files go. The row stays as a bare ID, because the audit record
-- refers to it. Agreements are never deleted.
CREATE OR REPLACE FUNCTION vector_competitive_task_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'draft' OR NEW.revision <> 1 THEN
      RAISE EXCEPTION 'Competitive tasks start as drafts' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id <> OLD.id OR NEW.owner_id <> OLD.owner_id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'Competitive task identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.state = 'draft' AND NEW.state = 'draft' AND NEW.revision = OLD.revision + 1 THEN
    RETURN NEW;
  END IF;
  IF OLD.state = 'draft' AND NEW.state = 'abandoned' AND NEW.revision = OLD.revision AND NEW.draft = '{}'::jsonb
     AND NOT EXISTS (SELECT FROM vector_competitive_inputs WHERE task_id = OLD.id)
     AND NOT EXISTS (SELECT FROM vector_task_materials WHERE task_id = OLD.id) THEN
    RETURN NEW;
  END IF;
  IF NEW.draft = OLD.draft AND NEW.revision = OLD.revision AND
     ((OLD.state = 'draft' AND NEW.state = 'committed' AND EXISTS (
       SELECT FROM vector_competitive_manifests WHERE task_id = OLD.id
     )) OR (OLD.state = 'committed' AND NEW.state = 'abandoned')) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Illegal competitive task transition or modification' USING ERRCODE = '23514';
END;
$$;
