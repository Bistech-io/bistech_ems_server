import { z } from 'zod';

const optionalBooleanQuery = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .optional()
  .transform((val) => val === true || val === 'true' || val === '1');

export const listNotificationsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(1000).optional().default(1),
  limit: z.coerce.number().int().min(1).max(50).optional().default(20),
  unreadOnly: optionalBooleanQuery,
  type: z.string().trim().min(1).max(80).optional(),
});

export type ListNotificationsQueryDto = z.infer<typeof listNotificationsQuerySchema>;
