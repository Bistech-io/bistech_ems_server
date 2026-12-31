import { z } from 'zod';

export const createGuestAccountSchema = z
  .object({
    displayName: z
      .string()
      .trim()
      .min(2, 'Name must be at least 2 characters')
      .max(80, 'Name must be 80 characters or fewer'),
    username: z
      .string()
      .trim()
      .toLowerCase()
      .min(3, 'Username must be at least 3 characters')
      .max(64, 'Username must be 64 characters or fewer')
      .regex(
        /^[a-z0-9._-]+$/,
        'Username may only contain letters, numbers, dots, underscores, and hyphens',
      ),
    email: z.string().trim().toLowerCase().email('Valid email is required').max(254),
    password: z
      .string()
      .min(8, 'Password must be at least 8 characters')
      .max(128, 'Password must be 128 characters or fewer'),
  })
  .strict();

export type CreateGuestAccountDto = z.infer<typeof createGuestAccountSchema>;
