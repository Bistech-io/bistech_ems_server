import { z } from 'zod';
import { createSubTaskSchema } from './sub-task.dto.js';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const linkedTicketsSchema = z
  .array(z.string().uuid('Each linked ticket must be a valid UUID'))
  .max(50, 'At most 50 links are allowed');

export const createTaskSchema = z
  .object({
    title: z.string().trim().min(1, 'title is required').max(150, 'title max 150 chars'),
    description: z.string().trim().max(4000, 'description max 4000 chars').optional(),
    priority: z.enum(['low', 'medium', 'high', 'urgent']).default('medium'),
    dueDate: z
      .string()
      .regex(ISO_DATE_RE, 'dueDate must be YYYY-MM-DD')
      .optional(),
    assignmentType: z.enum(['self', 'individual', 'team', 'unassigned']),
    /** Puts the ticket in a project. The project follows from the phase. */
    phaseId: z.string().uuid('phaseId must be a valid UUID').optional(),
    /** Only in a project: the department that does the work, when it is not the project's. */
    departmentId: z.string().uuid('departmentId must be a valid UUID').optional(),
    dependsOn: linkedTicketsSchema.optional(),
    blocks: linkedTicketsSchema.optional(),
    assigneeId: z.string().uuid('assigneeId must be a valid UUID').optional(),
    assigneeIds: z
      .array(z.string().uuid('Each assigneeId must be a valid UUID'))
      .min(1, 'At least one assignee is required')
      .max(50, 'At most 50 assignees are allowed')
      .optional(),
    teamId: z.string().uuid('teamId must be a valid UUID').optional(),
    requiresReview: z.boolean().optional(),
    subTasks: z
      .array(createSubTaskSchema)
      .max(50, 'At most 50 sub-tasks are allowed')
      .optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.departmentId !== undefined && data.phaseId === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['departmentId'],
        message: 'departmentId can only be set together with phaseId',
      });
    }
    if (data.assignmentType === 'unassigned') {
      if (data.phaseId === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['phaseId'],
          message: 'A task without an assignee needs a project phase',
        });
      }
      for (const field of ['assigneeId', 'assigneeIds', 'teamId'] as const) {
        if (data[field] !== undefined) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [field],
            message: `${field} must not be set for unassigned tasks`,
          });
        }
      }
    } else if (data.assignmentType === 'self') {
      if (data.assigneeId !== undefined || data.assigneeIds !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [data.assigneeIds !== undefined ? 'assigneeIds' : 'assigneeId'],
          message: 'assigneeId must not be set for self tasks',
        });
      }
      if (data.teamId !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['teamId'],
          message: 'teamId must not be set for self tasks',
        });
      }
    } else if (data.assignmentType === 'individual') {
      const hasAnyAssignee =
        Boolean(data.assigneeId) ||
        (Array.isArray(data.assigneeIds) && data.assigneeIds.length > 0);
      if (!hasAnyAssignee) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['assigneeIds'],
          message: 'At least one assignee is required for individual tasks',
        });
      }
      if (data.teamId !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['teamId'],
          message: 'teamId must not be set for individual tasks',
        });
      }
    } else if (data.assignmentType === 'team') {
      if (!data.teamId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['teamId'],
          message: 'teamId is required for team tasks',
        });
      }
      if (data.assigneeId !== undefined || data.assigneeIds !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [data.assigneeIds !== undefined ? 'assigneeIds' : 'assigneeId'],
          message: 'assigneeId must not be set for team tasks',
        });
      }
    }

    if (data.dueDate) {
      // Allow a 1-day UTC buffer so "today" in negative UTC offsets never fails midnight checks.
      const minDate = new Date();
      minDate.setUTCDate(minDate.getUTCDate() - 1);
      const minIso = minDate.toISOString().slice(0, 10);
      const maxDate = new Date();
      maxDate.setUTCFullYear(maxDate.getUTCFullYear() + 2);
      const maxIso = maxDate.toISOString().slice(0, 10);

      if (data.dueDate < minIso) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['dueDate'],
          message: 'dueDate cannot be in the past',
        });
      } else if (data.dueDate > maxIso) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['dueDate'],
          message: 'dueDate cannot be more than 2 years ahead',
        });
      }
    }
  });

export type CreateTaskDto = z.infer<typeof createTaskSchema>;

export const taskOlderThanRangeSchema = z.enum(['1w', '2w', '1m', '2m']);
export type TaskOlderThanRange = z.infer<typeof taskOlderThanRangeSchema>;

const createdRangeFields = {
  olderThan: taskOlderThanRangeSchema.optional(),
  createdFrom: z.string().regex(ISO_DATE_RE, 'createdFrom must be YYYY-MM-DD').optional(),
  createdTo: z.string().regex(ISO_DATE_RE, 'createdTo must be YYYY-MM-DD').optional(),
};

export const listTasksQuerySchema = z
  .object({
    status: z.enum(['active', 'cancelled']).optional(),
    priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
    assigneeId: z.string().uuid('assigneeId must be a valid UUID').optional(),
    teamId: z.string().uuid('teamId must be a valid UUID').optional(),
    departmentId: z.string().uuid('departmentId must be a valid UUID').optional(),
    createdBy: z.string().uuid('createdBy must be a valid UUID').optional(),
    dueFrom: z.string().regex(ISO_DATE_RE, 'dueFrom must be YYYY-MM-DD').optional(),
    dueTo: z.string().regex(ISO_DATE_RE, 'dueTo must be YYYY-MM-DD').optional(),
    overdue: z.enum(['true', 'false']).optional(),
    ageBucket: z.enum(['recent', 'older', 'all']).optional(),
    ...createdRangeFields,
    sort: z.enum(['dueDate', 'priority', 'createdAt']).default('createdAt'),
    order: z.enum(['asc', 'desc']).default('desc'),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .refine((d) => !(d.dueFrom && d.dueTo && d.dueFrom > d.dueTo), {
    message: 'dueFrom must be on or before dueTo',
    path: ['dueFrom'],
  })
  .refine((d) => !(d.createdFrom && d.createdTo && d.createdFrom > d.createdTo), {
    message: 'createdFrom must be on or before createdTo',
    path: ['createdFrom'],
  });

export type ListTasksQueryDto = z.infer<typeof listTasksQuerySchema>;

export const deleteOldTasksQuerySchema = z
  .object({
    ...createdRangeFields,
  })
  .refine((d) => !(d.createdFrom && d.createdTo && d.createdFrom > d.createdTo), {
    message: 'createdFrom must be on or before createdTo',
    path: ['createdFrom'],
  });

export type DeleteOldTasksQueryDto = z.infer<typeof deleteOldTasksQuerySchema>;

export const updateTaskSchema = z
  .object({
    title: z.string().trim().min(1, 'title cannot be empty').max(150).optional(),
    description: z.string().trim().max(4000).nullable().optional(),
    priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
    dueDate: z.string().regex(ISO_DATE_RE, 'dueDate must be YYYY-MM-DD').nullable().optional(),
    requiresReview: z.boolean().optional(),
  })
  .strict();

export type UpdateTaskDto = z.infer<typeof updateTaskSchema>;

export const cancelTaskSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(1, 'Cancel reason is required')
      .max(500, 'Cancel reason must be 500 characters or fewer'),
  })
  .strict();

export type CancelTaskDto = z.infer<typeof cancelTaskSchema>;

export const assignTaskSchema = z
  .object({
    assigneeId: z.string().uuid('assigneeId must be a valid UUID'),
  })
  .strict();

export type AssignTaskDto = z.infer<typeof assignTaskSchema>;
