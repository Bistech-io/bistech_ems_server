-- CreateIndex
CREATE INDEX "user_sessions_user_id_idx" ON "user_sessions"("user_id");

-- CreateIndex
CREATE INDEX "team_members_organization_id_employee_id_removed_at_idx" ON "team_members"("organization_id", "employee_id", "removed_at");

-- CreateIndex
CREATE INDEX "team_members_organization_id_team_id_removed_at_idx" ON "team_members"("organization_id", "team_id", "removed_at");

-- CreateIndex
CREATE INDEX "tasks_organization_id_created_at_idx" ON "tasks"("organization_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "task_submissions_organization_id_review_status_idx" ON "task_submissions"("organization_id", "review_status");

-- CreateIndex
CREATE INDEX "notifications_user_id_read_at_idx" ON "notifications"("user_id", "read_at");

