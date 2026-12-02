export type SubTaskProgressStats = {
  total: number;
  completed: number;
  inProgress: number;
  pending: number;
  completionPercentage: number;
};

/** Computes aggregate completion counts and percentage from sub-task statuses. */
export function computeSubTaskProgress(
  statuses: ReadonlyArray<{ status: string }>,
): SubTaskProgressStats {
  const total = statuses.length;
  const completed = statuses.filter((s) => s.status === 'COMPLETED').length;
  const inProgress = statuses.filter((s) => s.status === 'IN_PROGRESS').length;
  const pending = statuses.filter((s) => s.status === 'PENDING').length;
  const completionPercentage = total === 0 ? 0 : Math.round((completed / total) * 100);

  return {
    total,
    completed,
    inProgress,
    pending,
    completionPercentage,
  };
}
