-- 0013_sub_tasks_and_attendance_checkout.sql
-- Aligns raw SQL migrations with prisma/schema.prisma (`check_out_at` on attendance_records and `sub_tasks`).

ALTER TABLE attendance_records
  ADD COLUMN IF NOT EXISTS check_out_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'SubTaskStatus') THEN
    CREATE TYPE "SubTaskStatus" AS ENUM ('PENDING', 'IN_PROGRESS', 'COMPLETED');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS sub_tasks (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL,
  task_id         UUID NOT NULL,
  created_by      UUID NOT NULL,
  title           TEXT NOT NULL,
  description     TEXT,
  status          "SubTaskStatus" NOT NULL DEFAULT 'PENDING',
  completed_at    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT sub_tasks_organization_id_task_id_fkey
    FOREIGN KEY (organization_id, task_id)
    REFERENCES tasks (organization_id, id)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT sub_tasks_organization_id_created_by_fkey
    FOREIGN KEY (organization_id, created_by)
    REFERENCES users (organization_id, id)
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS sub_tasks_task_id_created_at_id_idx
  ON sub_tasks (task_id, created_at, id);

CREATE INDEX IF NOT EXISTS sub_tasks_organization_id_task_id_status_idx
  ON sub_tasks (organization_id, task_id, status);
