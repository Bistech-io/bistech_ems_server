-- Allow deleting parent tasks cleanly (clearing child comments and assignment status events)
-- while keeping child rows immutable against updates.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'block_mutation') THEN
    DROP TRIGGER IF EXISTS task_comments_append_only_row ON task_comments;
    CREATE TRIGGER task_comments_append_only_row
      BEFORE UPDATE ON task_comments
      FOR EACH ROW EXECUTE FUNCTION block_mutation();

    DROP TRIGGER IF EXISTS task_status_events_append_only_row ON task_status_events;
    CREATE TRIGGER task_status_events_append_only_row
      BEFORE UPDATE ON task_status_events
      FOR EACH ROW EXECUTE FUNCTION block_mutation();
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ems_app') THEN
    GRANT DELETE ON tasks, task_assignments, task_submissions, task_comments, task_status_events TO ems_app;
  END IF;
END $$;
