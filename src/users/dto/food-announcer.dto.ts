import { z } from 'zod';

export const assignFoodAnnouncerSchema = z
  .object({
    userId: z.string().uuid('userId must be a valid UUID'),
  })
  .strict();

export type AssignFoodAnnouncerDto = z.infer<typeof assignFoodAnnouncerSchema>;
