-- F-063: projects, phases, dependency links, card positions and project history.
-- Additive: existing tasks keep working and have no project.

-- AlterEnum (not used in this migration, so it is safe inside the same transaction)
ALTER TYPE "AssignmentType" ADD VALUE 'unassigned';

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "department_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "created_by" UUID NOT NULL,
    "handed_over_to" TEXT,
    "handover_note" TEXT,
    "handed_over_by" UUID,
    "handed_over_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "projects_key_chk" CHECK ("key" ~ '^[A-Z][A-Z0-9]{1,9}$'),
    CONSTRAINT "projects_name_chk" CHECK (char_length("name") BETWEEN 1 AND 120),
    CONSTRAINT "projects_handover_chk" CHECK (
        num_nonnulls("handed_over_to", "handed_over_by", "handed_over_at") IN (0, 3)
        AND ("handover_note" IS NULL OR "handed_over_at" IS NOT NULL)
    )
);

-- CreateTable
CREATE TABLE "project_phases" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "project_phases_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "project_phases_name_chk" CHECK (char_length("name") BETWEEN 1 AND 60)
);

-- CreateTable
CREATE TABLE "task_dependencies" (
    "organization_id" UUID NOT NULL,
    "blocker_task_id" UUID NOT NULL,
    "blocked_task_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_dependencies_pkey" PRIMARY KEY ("blocker_task_id", "blocked_task_id"),
    CONSTRAINT "task_dependencies_self_chk" CHECK ("blocker_task_id" <> "blocked_task_id")
);

-- CreateTable
CREATE TABLE "task_board_positions" (
    "task_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "dx" DOUBLE PRECISION NOT NULL,
    "dy" DOUBLE PRECISION NOT NULL,
    "updated_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_board_positions_pkey" PRIMARY KEY ("task_id")
);

-- CreateTable
CREATE TABLE "project_history" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "department_id" UUID NOT NULL,
    "handed_over_to" TEXT NOT NULL,
    "handed_over_at" TIMESTAMPTZ NOT NULL,
    "closed_by" UUID NOT NULL,
    "closed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ticket_count" INTEGER NOT NULL,
    "done_count" INTEGER NOT NULL,
    "data" JSONB NOT NULL,

    CONSTRAINT "project_history_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "project_history_counts_chk" CHECK ("done_count" BETWEEN 0 AND "ticket_count")
);

-- AlterTable
ALTER TABLE "tasks"
    ADD COLUMN "project_id" UUID,
    ADD COLUMN "phase_id" UUID,
    ADD COLUMN "ref" TEXT,
    ADD COLUMN "workflow_status" "AssignmentStatus" NOT NULL DEFAULT 'todo',
    ADD CONSTRAINT "tasks_project_shape_chk" CHECK (num_nonnulls("project_id", "phase_id", "ref") IN (0, 3)),
    ADD CONSTRAINT "tasks_ref_chk" CHECK (char_length("ref") <= 40 AND "ref" ~ '^[A-Z][A-Z0-9]{1,9}-[A-Z0-9][A-Z0-9-]*$');

-- A ticket with no assignee has no assignment row, so its events point at the ticket itself.
ALTER TABLE "task_status_events"
    ALTER COLUMN "assignment_id" DROP NOT NULL,
    ADD COLUMN "task_id" UUID,
    ADD CONSTRAINT "task_status_events_target_chk" CHECK (num_nonnulls("assignment_id", "task_id") >= 1);

-- Fill the board status of existing tasks from their assignments (FSD 2.8).
-- The updated_at trigger is paused so that existing tasks do not look freshly edited.
ALTER TABLE "tasks" DISABLE TRIGGER USER;

UPDATE "tasks" t
SET "workflow_status" = CASE
    WHEN t."status" = 'cancelled' THEN 'cancelled'
    WHEN a."open_count" = 0 THEN 'done'
    WHEN a."todo_count" = a."total" THEN 'todo'
    WHEN a."todo_count" + a."progress_count" > 0 THEN 'in_progress'
    WHEN a."changes_count" > 0 THEN 'changes_requested'
    ELSE 'in_review'
  END::"AssignmentStatus"
FROM (
  SELECT t2."id",
    count(x."id") AS "total",
    count(x."id") FILTER (WHERE x."status" <> 'done') AS "open_count",
    count(x."id") FILTER (WHERE x."status" = 'todo') AS "todo_count",
    count(x."id") FILTER (WHERE x."status" = 'in_progress') AS "progress_count",
    count(x."id") FILTER (WHERE x."status" = 'changes_requested') AS "changes_count"
  FROM "tasks" t2
  LEFT JOIN "task_assignments" x ON x."task_id" = t2."id" AND x."status" <> 'cancelled'
  GROUP BY t2."id"
) a
WHERE a."id" = t."id" AND (t."status" = 'cancelled' OR a."total" > 0);

ALTER TABLE "tasks" ENABLE TRIGGER USER;

-- CreateIndex
CREATE UNIQUE INDEX "projects_organization_id_id_key" ON "projects"("organization_id", "id");
CREATE UNIQUE INDEX "projects_organization_id_key_key" ON "projects"("organization_id", "key");
CREATE INDEX "projects_organization_id_department_id_idx" ON "projects"("organization_id", "department_id");

CREATE UNIQUE INDEX "project_phases_organization_id_project_id_id_key" ON "project_phases"("organization_id", "project_id", "id");
CREATE UNIQUE INDEX "project_phases_project_id_name_key" ON "project_phases"("project_id", "name");

CREATE UNIQUE INDEX "tasks_organization_id_ref_key" ON "tasks"("organization_id", "ref");
CREATE INDEX "tasks_organization_id_project_id_phase_id_idx" ON "tasks"("organization_id", "project_id", "phase_id");

CREATE INDEX "task_dependencies_blocked_task_id_idx" ON "task_dependencies"("blocked_task_id");
CREATE INDEX "task_dependencies_organization_id_idx" ON "task_dependencies"("organization_id");
CREATE UNIQUE INDEX "task_board_positions_organization_id_task_id_key" ON "task_board_positions"("organization_id", "task_id");

CREATE UNIQUE INDEX "project_history_organization_id_key_key" ON "project_history"("organization_id", "key");
CREATE INDEX "project_history_organization_id_closed_at_idx" ON "project_history"("organization_id", "closed_at" DESC);

CREATE INDEX "task_status_events_task_id_created_at_id_idx" ON "task_status_events"("task_id", "created_at", "id");

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_organization_id_department_id_fkey"
    FOREIGN KEY ("organization_id", "department_id") REFERENCES "departments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "projects" ADD CONSTRAINT "projects_organization_id_created_by_fkey"
    FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "projects" ADD CONSTRAINT "projects_organization_id_handed_over_by_fkey"
    FOREIGN KEY ("organization_id", "handed_over_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "project_phases" ADD CONSTRAINT "project_phases_organization_id_project_id_fkey"
    FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "tasks" ADD CONSTRAINT "tasks_organization_id_project_id_fkey"
    FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Includes project_id, so a ticket cannot use a phase of another project.
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_organization_id_project_id_phase_id_fkey"
    FOREIGN KEY ("organization_id", "project_id", "phase_id") REFERENCES "project_phases"("organization_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_organization_id_blocker_task_id_fkey"
    FOREIGN KEY ("organization_id", "blocker_task_id") REFERENCES "tasks"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_organization_id_blocked_task_id_fkey"
    FOREIGN KEY ("organization_id", "blocked_task_id") REFERENCES "tasks"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_organization_id_created_by_fkey"
    FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "task_board_positions" ADD CONSTRAINT "task_board_positions_organization_id_task_id_fkey"
    FOREIGN KEY ("organization_id", "task_id") REFERENCES "tasks"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "task_board_positions" ADD CONSTRAINT "task_board_positions_organization_id_updated_by_fkey"
    FOREIGN KEY ("organization_id", "updated_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "project_history" ADD CONSTRAINT "project_history_organization_id_department_id_fkey"
    FOREIGN KEY ("organization_id", "department_id") REFERENCES "departments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "project_history" ADD CONSTRAINT "project_history_organization_id_closed_by_fkey"
    FOREIGN KEY ("organization_id", "closed_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "task_status_events" ADD CONSTRAINT "task_status_events_organization_id_task_id_fkey"
    FOREIGN KEY ("organization_id", "task_id") REFERENCES "tasks"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Triggers: updated_at, and an append-only project history
CREATE TRIGGER "projects_set_updated_at" BEFORE UPDATE ON "projects"
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER "task_board_positions_set_updated_at" BEFORE UPDATE ON "task_board_positions"
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER "project_history_append_only_row" BEFORE UPDATE OR DELETE ON "project_history"
    FOR EACH ROW EXECUTE FUNCTION block_mutation();
CREATE TRIGGER "project_history_append_only_truncate" BEFORE TRUNCATE ON "project_history"
    FOR EACH STATEMENT EXECUTE FUNCTION block_mutation();

-- Conditional least-privilege grants for ems_app
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ems_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      projects, project_phases, task_dependencies, task_board_positions
    TO ems_app;
    GRANT SELECT, INSERT ON project_history TO ems_app;
  END IF;
END $$;
