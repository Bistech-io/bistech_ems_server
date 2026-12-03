import { z } from 'zod';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ALPHA_NAME_RE = /^[A-Za-z\s]+$/;
const DIGITS_ONLY_RE = /^\+?\d+$/;
const emptyToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);

export const updateEmployeeSchema = z
  .object({
    firstName: z
      .string()
      .trim()
      .min(1, 'firstName cannot be empty')
      .max(100)
      .regex(ALPHA_NAME_RE, 'firstName must contain only alphabets')
      .optional(),
    lastName: z
      .string()
      .trim()
      .min(1, 'lastName cannot be empty')
      .max(100)
      .regex(ALPHA_NAME_RE, 'lastName must contain only alphabets')
      .optional(),
    workEmail: z.string().trim().email('workEmail must be a valid email').optional(),
    phone: z.preprocess(
      emptyToNull,
      z
        .string()
        .trim()
        .regex(DIGITS_ONLY_RE, 'phone must contain only numbers')
        .max(30)
        .nullable()
        .optional(),
    ),
    employmentType: z.enum(['full_time', 'part_time', 'contract', 'intern']).optional(),
    employmentStatus: z.enum(['active', 'inactive', 'suspended']).optional(),
    joiningDate: z
      .string()
      .regex(ISO_DATE_RE, 'joiningDate must be YYYY-MM-DD')
      .optional(),
    designationId: z.string().uuid('designationId must be a valid UUID').optional(),
    designationTitle: z.string().trim().min(1).max(100).optional(),
    departmentId: z.string().uuid('departmentId must be a valid UUID').optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

export type UpdateEmployeeDto = z.infer<typeof updateEmployeeSchema>;
