import { z } from 'zod';

export const feedbackKindSchema = z.enum(['issue', 'suggestion']);
export const feedbackCategorySchema = z.enum([
  'general',
  'attendance',
  'tasks',
  'system',
  'workplace',
  'food',
  'other',
]);
export const feedbackStatusSchema = z.enum(['open', 'in_review', 'resolved', 'closed']);

export const createFeedbackSchema = z
  .object({
    isNotice: z.boolean().default(false),
    kind: feedbackKindSchema.default('suggestion'),
    category: feedbackCategorySchema.default('general'),
    subject: z
      .string()
      .trim()
      .min(1, 'Subject is required')
      .max(150, 'Subject cannot exceed 150 characters'),
    body: z
      .string()
      .trim()
      .min(1, 'Description is required')
      .max(4000, 'Description cannot exceed 4000 characters'),
    pinExpiresAt: z
      .string()
      .datetime({ offset: true, message: 'Pin expiry must be a valid ISO-8601 timestamp' })
      .nullable()
      .optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    // A food menu can have a short title and a single short item, such as "Egg".
    if (data.category !== 'food' && data.subject.length < 5) {
      ctx.addIssue({
        code: 'custom',
        path: ['subject'],
        message: 'Subject must be at least 5 characters',
      });
    }
    if (data.category !== 'food' && data.body.length < 10) {
      ctx.addIssue({
        code: 'custom',
        path: ['body'],
        message: 'Description must be at least 10 characters',
      });
    }
    if (data.category === 'food' && !data.isNotice) {
      ctx.addIssue({
        code: 'custom',
        path: ['category'],
        message: 'The food category is only for food announcements',
      });
    }
    // Food expires at the end of its serving date, so the menu of a past day is always deleted.
    if (data.category === 'food' && data.isNotice && !data.pinExpiresAt) {
      ctx.addIssue({
        code: 'custom',
        path: ['pinExpiresAt'],
        message: 'A food announcement needs a serving date',
      });
    }
    if (data.pinExpiresAt) {
      if (!data.isNotice) {
        ctx.addIssue({
          code: 'custom',
          path: ['pinExpiresAt'],
          message: 'Pin timeout can only be set on pinned notices',
        });
        return;
      }
      if (new Date(data.pinExpiresAt).getTime() <= Date.now()) {
        ctx.addIssue({
          code: 'custom',
          path: ['pinExpiresAt'],
          message: 'Pin expiry must be in the future',
        });
      }
    }
  });

export type CreateFeedbackDto = z.infer<typeof createFeedbackSchema>;

const optionalBooleanQuerySchema = z.preprocess((val) => {
  if (val === 'true' || val === true) return true;
  if (val === 'false' || val === false) return false;
  return val;
}, z.boolean().optional());

export const listFeedbackQuerySchema = z.object({
  isNotice: optionalBooleanQuerySchema,
  kind: feedbackKindSchema.optional(),
  category: feedbackCategorySchema.optional(),
  status: feedbackStatusSchema.optional(),
  /** When set, each post includes its first N comments, saving one request per post. */
  commentsLimit: z.coerce.number().int().min(1).max(50).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type ListFeedbackQueryDto = z.infer<typeof listFeedbackQuerySchema>;

export const updateFeedbackSchema = z
  .object({
    status: feedbackStatusSchema.optional(),
    resolutionNote: z
      .string()
      .trim()
      .max(2000, 'Resolution note cannot exceed 2000 characters')
      .nullable()
      .optional(),
  })
  .strict()
  .refine(
    (data) => data.status !== undefined || data.resolutionNote !== undefined,
    { message: 'At least one of status or resolutionNote must be provided' },
  );

export type UpdateFeedbackDto = z.infer<typeof updateFeedbackSchema>;

export const createFeedbackCommentSchema = z
  .object({
    body: z
      .string()
      .trim()
      .min(1, 'Comment body is required')
      .max(2000, 'Comment cannot exceed 2000 characters'),
  })
  .strict();

export type CreateFeedbackCommentDto = z.infer<typeof createFeedbackCommentSchema>;

export const updateFeedbackCommentSchema = createFeedbackCommentSchema;
export type UpdateFeedbackCommentDto = CreateFeedbackCommentDto;

export const listFeedbackCommentsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type ListFeedbackCommentsQueryDto = z.infer<
  typeof listFeedbackCommentsQuerySchema
>;
