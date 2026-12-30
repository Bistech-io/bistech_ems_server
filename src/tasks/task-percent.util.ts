/** Used when a ticket has no checklist (FSD 2.11). */
const PERCENT_BY_STATUS: Record<string, number> = {
  in_progress: 45,
  changes_requested: 60,
  in_review: 80,
};

/** % done of a ticket. The board fills the lines after the ticket with it. */
export function computePercentDone(
  workflowStatus: string,
  checklist: ReadonlyArray<{ status: string }>,
): number {
  if (workflowStatus === 'done') return 100;
  if (workflowStatus === 'todo' || workflowStatus === 'cancelled') return 0;
  if (checklist.length === 0) return PERCENT_BY_STATUS[workflowStatus] ?? 0;
  const finished = checklist.filter((item) => item.status === 'COMPLETED').length;
  return Math.min(90, Math.round((finished / checklist.length) * 100));
}
