import { z } from 'zod';

export const NOTIFICATION_MUTEABLE_CATEGORIES = [
  'tasks',
  'subtasks',
  'teams',
  'board',
  'attendance',
  'organization',
] as const;

export const NOTIFICATION_ALL_CATEGORIES = [
  ...NOTIFICATION_MUTEABLE_CATEGORIES,
  'governance',
  'security',
] as const;

export const NOTIFICATION_DIGEST_MODES = ['immediate', 'daily', 'off'] as const;

export type NotificationMuteableCategory = (typeof NOTIFICATION_MUTEABLE_CATEGORIES)[number];
export type NotificationFilterCategory = (typeof NOTIFICATION_ALL_CATEGORIES)[number];
export type NotificationDigestMode = (typeof NOTIFICATION_DIGEST_MODES)[number];

const optionalBooleanQuery = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .optional()
  .transform((val) => val === true || val === 'true' || val === '1');

export const listNotificationsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(1000).optional().default(1),
  limit: z.coerce.number().int().min(1).max(50).optional().default(20),
  unreadOnly: optionalBooleanQuery,
  type: z.string().trim().min(1).max(80).optional(),
  category: z.enum(NOTIFICATION_ALL_CATEGORIES).optional(),
});

export type ListNotificationsQueryDto = z.infer<typeof listNotificationsQuerySchema>;

export const updateNotificationPreferencesSchema = z
  .object({
    mutedCategories: z
      .array(z.enum(NOTIFICATION_MUTEABLE_CATEGORIES))
      .max(NOTIFICATION_MUTEABLE_CATEGORIES.length)
      .transform((items) => Array.from(new Set(items)))
      .optional(),
    emailEnabled: z.boolean().optional(),
    digestMode: z.enum(NOTIFICATION_DIGEST_MODES).optional(),
  })
  .strict();

export type UpdateNotificationPreferencesDto = z.infer<
  typeof updateNotificationPreferencesSchema
>;

export const unreadCountQuerySchema = z.object({
  workspaceVersion: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.coerce.number().int().min(0).optional(),
  ),
});

export type UnreadCountQueryDto = z.infer<typeof unreadCountQuerySchema>;
