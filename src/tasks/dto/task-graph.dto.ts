import { z } from 'zod';

const uuid = (name: string) => z.string().uuid(`${name} must be a valid UUID`);

export const taskGraphQuerySchema = z.object({
  departmentId: uuid('departmentId').optional(),
  projectId: uuid('projectId').optional(),
});
export type TaskGraphQueryDto = z.infer<typeof taskGraphQuerySchema>;

export const kanbanQuerySchema = taskGraphQuerySchema.extend({
  mine: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export type KanbanQueryDto = z.infer<typeof kanbanQuerySchema>;

export const moveTaskSchema = z
  .object({
    status: z.enum(['todo', 'in_progress', 'in_review', 'changes_requested', 'done']),
    note: z.string().trim().max(500, 'note max 500 chars').optional(),
  })
  .strict();
export type MoveTaskDto = z.infer<typeof moveTaskSchema>;

export const addDependencySchema = z.object({ blockerId: uuid('blockerId') }).strict();
export type AddDependencyDto = z.infer<typeof addDependencySchema>;

const offset = z.number().finite().min(-100_000).max(100_000);

export const savePositionsSchema = z
  .object({
    positions: z
      .array(
        z
          .object({
            taskId: uuid('taskId'),
            /** null puts the card back in its automatic place. */
            offset: z.object({ dx: offset, dy: offset }).strict().nullable(),
          })
          .strict(),
      )
      .min(1, 'At least one position is required')
      .max(500, 'At most 500 positions are allowed'),
  })
  .strict()
  .refine((d) => new Set(d.positions.map((p) => p.taskId)).size === d.positions.length, {
    message: 'Each ticket can appear only once',
    path: ['positions'],
  });
export type SavePositionsDto = z.infer<typeof savePositionsSchema>;
