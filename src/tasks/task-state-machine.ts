import { ConflictException } from '@nestjs/common';

export type AssignmentWorkflowStatus =
  | 'todo'
  | 'in_progress'
  | 'in_review'
  | 'changes_requested'
  | 'done'
  | 'cancelled';

export function assertCanSubmitFromStatus(status: AssignmentWorkflowStatus): void {
  if (
    status !== 'todo' &&
    status !== 'in_progress' &&
    status !== 'changes_requested'
  ) {
    throw new ConflictException({
      code: 'INVALID_TASK_TRANSITION',
      message: `Cannot submit work when assignment status is ${status}`,
    });
  }
}
