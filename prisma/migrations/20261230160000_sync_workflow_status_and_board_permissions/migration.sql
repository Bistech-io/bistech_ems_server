-- F-064: keep tasks.workflow_status in step with the assignments, and add the board permissions.

-- Board status of a ticket, from its non-cancelled assignments (FSD 2.8).
-- NULL when nobody is assigned: the ticket then keeps the status it has.
CREATE FUNCTION task_status_from_assignments(p_task_id UUID) RETURNS "AssignmentStatus"
LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN count(*) = 0 THEN NULL
    WHEN bool_and(status = 'done') THEN 'done'::"AssignmentStatus"
    WHEN bool_and(status = 'todo') THEN 'todo'::"AssignmentStatus"
    WHEN bool_or(status IN ('todo', 'in_progress')) THEN 'in_progress'::"AssignmentStatus"
    WHEN bool_or(status = 'changes_requested') THEN 'changes_requested'::"AssignmentStatus"
    ELSE 'in_review'::"AssignmentStatus"
  END
  FROM task_assignments
  WHERE task_id = p_task_id AND status <> 'cancelled'
$$;

CREATE FUNCTION sync_task_workflow_status() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- Lock first, so two people changing their parts at once cannot leave an old result behind.
  PERFORM 1 FROM tasks
  WHERE id IN (SELECT task_id FROM changed_rows)
  ORDER BY id
  FOR UPDATE;

  UPDATE tasks t
  SET workflow_status = s.next_status
  FROM (
    SELECT x.task_id, task_status_from_assignments(x.task_id) AS next_status
    FROM (SELECT DISTINCT task_id FROM changed_rows) x
  ) s
  WHERE t.id = s.task_id
    AND t.status <> 'cancelled'
    AND s.next_status IS NOT NULL
    AND t.workflow_status <> s.next_status;
  RETURN NULL;
END $$;

CREATE TRIGGER task_assignments_sync_status_insert AFTER INSERT ON task_assignments
  REFERENCING NEW TABLE AS changed_rows
  FOR EACH STATEMENT EXECUTE FUNCTION sync_task_workflow_status();
CREATE TRIGGER task_assignments_sync_status_update AFTER UPDATE ON task_assignments
  REFERENCING NEW TABLE AS changed_rows
  FOR EACH STATEMENT EXECUTE FUNCTION sync_task_workflow_status();

CREATE FUNCTION cancel_task_workflow_status() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.workflow_status := 'cancelled';
  RETURN NEW;
END $$;

CREATE TRIGGER tasks_cancel_workflow_status BEFORE INSERT OR UPDATE ON tasks
  FOR EACH ROW WHEN (NEW.status = 'cancelled')
  EXECUTE FUNCTION cancel_task_workflow_status();

-- Once more for tasks changed between the previous migration and this one.
-- Only the updated_at trigger is paused, so tasks do not look freshly edited.
ALTER TABLE tasks DISABLE TRIGGER USER;
UPDATE tasks SET workflow_status = 'cancelled'
WHERE status = 'cancelled' AND workflow_status <> 'cancelled';
UPDATE tasks t SET workflow_status = task_status_from_assignments(t.id)
WHERE t.status <> 'cancelled'
  AND t.workflow_status <> task_status_from_assignments(t.id);
ALTER TABLE tasks ENABLE TRIGGER USER;

-- New permissions, given to the system roles that already exist (FSD section 1).
INSERT INTO permissions (key, description) VALUES
  ('task.board.org', 'View the organization task board'),
  ('project.create', 'Create projects in allowed departments')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id, scope)
SELECT r.id, p.id,
  (CASE WHEN p.key = 'task.board.org' OR r.name = 'super_admin' THEN 'org' ELSE 'department' END)::"PermissionScope"
FROM roles r
JOIN permissions p ON p.key IN ('task.board.org', 'project.create')
WHERE r.name IN ('super_admin', 'hr_manager', 'dept_head', 'department_head', 'employee')
   OR (r.name = 'guest' AND p.key = 'task.board.org')
ON CONFLICT DO NOTHING;
