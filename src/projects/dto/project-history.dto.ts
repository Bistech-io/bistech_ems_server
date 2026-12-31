import { z } from 'zod';

export const handoverSchema = z
  .object({
    handedOverTo: z
      .string()
      .trim()
      .min(1, 'handedOverTo is required')
      .max(120, 'handedOverTo max 120 chars'),
    note: z.string().trim().max(500, 'note max 500 chars').optional(),
  })
  .strict();
export type HandoverDto = z.infer<typeof handoverSchema>;

export const listHistoryQuerySchema = z.object({
  departmentId: z.string().uuid('departmentId must be a valid UUID').optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type ListHistoryQueryDto = z.infer<typeof listHistoryQuerySchema>;
