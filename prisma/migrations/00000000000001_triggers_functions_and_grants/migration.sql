-- Database-level functions, triggers, and optional least-privilege role grants.
-- Keeps runtime protections active alongside Prisma schema tables.

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION block_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: table is append-only', TG_OP, TG_TABLE_NAME
    USING ERRCODE = '42501';
END $$;

CREATE OR REPLACE FUNCTION team_members_check_department() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  emp_dept  uuid;
  team_dept uuid;
BEGIN
  SELECT department_id INTO emp_dept  FROM employees WHERE organization_id = NEW.organization_id AND id = NEW.employee_id;
  SELECT department_id INTO team_dept FROM teams     WHERE organization_id = NEW.organization_id AND id = NEW.team_id;
  IF emp_dept IS DISTINCT FROM team_dept THEN
    RAISE EXCEPTION 'employee % is not in the department of team %', NEW.employee_id, NEW.team_id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION managed_employee_ids(p_org uuid, p_head_employee_id uuid)
RETURNS SETOF uuid
LANGUAGE sql STABLE AS $$
  SELECT e.id
  FROM departments d
  JOIN employees e
    ON e.organization_id = d.organization_id AND e.department_id = d.id
  WHERE d.organization_id = p_org
    AND d.head_employee_id = p_head_employee_id
$$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'organizations','users','roles','departments','designations','employees',
    'employee_profiles','users_info','attendance_records','teams','tasks',
    'sub_tasks','task_assignments','feedback_items','feedback_comments'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_set_updated_at', t);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()',
      t || '_set_updated_at', t
    );
  END LOOP;

  -- Append-only tables: block UPDATE/DELETE per row and TRUNCATE per statement.
  FOREACH t IN ARRAY ARRAY[
    'audit_logs','task_status_events','employee_employment_history','attendance_corrections','task_comments'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_append_only_row', t);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION block_mutation()',
      t || '_append_only_row', t
    );
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_append_only_truncate', t);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION block_mutation()',
      t || '_append_only_truncate', t
    );
  END LOOP;

  DROP TRIGGER IF EXISTS team_members_department_chk ON team_members;
  CREATE TRIGGER team_members_department_chk
    BEFORE INSERT ON team_members
    FOR EACH ROW EXECUTE FUNCTION team_members_check_department();
END $$;

-- Conditional least-privilege grants for `ems_app` when split runtime/migrator roles are provisioned
-- (Safe no-op when running under Neon's default owner role without `ems_app`).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ems_app') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
    GRANT USAGE ON SCHEMA public TO ems_app;

    -- Read/write tables
    GRANT SELECT, INSERT, UPDATE ON
      organizations, users, departments, designations, employees,
      employee_profiles, users_info, attendance_records, teams, team_members,
      tasks, task_assignments, task_submissions
    TO ems_app;

    -- Read/write tables where application workflows also support deletion
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      roles, role_permissions, sub_tasks, feedback_items, feedback_comments,
      user_sessions, auth_tokens, otp_challenges, notifications, idempotency_keys
    TO ems_app;

    GRANT SELECT, INSERT, DELETE ON user_roles, holidays TO ems_app;

    -- Append-only tables: INSERT + SELECT only (triggers enforce immutability)
    GRANT SELECT, INSERT ON
      audit_logs, task_status_events, employee_employment_history, attendance_corrections, task_comments
    TO ems_app;

    -- Global permission catalogue: read-only at runtime
    GRANT SELECT ON permissions TO ems_app;

    GRANT EXECUTE ON FUNCTION managed_employee_ids(uuid, uuid) TO ems_app;
  END IF;
END $$;
