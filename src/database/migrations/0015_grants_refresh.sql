-- 0014_grants_refresh.sql
-- Refreshes updated_at triggers and ems_app least-privilege grants for tables added in 0010-0013.

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users_info', 'sub_tasks', 'feedback_comments'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_set_updated_at', t);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()',
      t || '_set_updated_at', t
    );
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ems_app') THEN
    GRANT SELECT, INSERT, UPDATE ON users_info TO ems_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON roles, role_permissions, sub_tasks, feedback_items, feedback_comments TO ems_app;
  END IF;
END $$;
