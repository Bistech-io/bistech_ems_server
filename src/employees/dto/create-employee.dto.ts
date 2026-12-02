import { z } from 'zod';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ALPHA_NAME_RE = /^[A-Za-z\s]+$/;
const DIGITS_ONLY_RE = /^\+?\d+$/;
const emptyToUndefined = (v: unknown) =>
  typeof v === 'string' && v.trim() === '' ? undefined : v;

export const createEmployeeSchema = z
  .object({
    firstName: z
      .string()
      .trim()
      .min(1, 'First name is required')
      .max(80)
      .regex(ALPHA_NAME_RE, 'First name must contain only alphabets'),
    lastName: z
      .string()
      .trim()
      .min(1, 'Last name is required')
      .max(80)
      .regex(ALPHA_NAME_RE, 'Last name must contain only alphabets'),
    username: z
      .string()
      .trim()
      .min(2, 'Username must be at least 2 characters')
      .toLowerCase()
      .optional(),
    workEmail: z.string().trim().email('Enter a valid work email address'),
    phone: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .trim()
        .regex(DIGITS_ONLY_RE, 'Work phone must contain only numbers')
        .max(30)
        .optional(),
    ),
    departmentId: z.string().uuid('Invalid department ID'),
    designationId: z.string().uuid('Invalid designation ID'),
    employmentType: z.enum(['full_time', 'part_time', 'contract', 'intern']),
    joiningDate: z
      .string()
      .regex(ISO_DATE_RE, 'Joining date must be in YYYY-MM-DD format'),
    roles: z
      .array(
        z
          .string()
          .trim()
          .toLowerCase()
          .min(2)
          .max(48)
          .regex(/^[a-z0-9_]+$/),
      )
      .optional()
      .default(['employee']),
    password: z.string().min(6).optional(),
    personalProfile: z
      .object({
        dateOfBirth: z.preprocess(
          emptyToUndefined,
          z.string().regex(ISO_DATE_RE, 'Date of birth must be in YYYY-MM-DD format').optional(),
        ),
        personalEmail: z.string().email().optional(),
        personalPhone: z.preprocess(
          emptyToUndefined,
          z
            .string()
            .trim()
            .regex(DIGITS_ONLY_RE, 'Personal phone must contain only numbers')
            .max(30)
            .optional(),
        ),
        addressLine: z.string().optional(),
        city: z.string().optional(),
        countryCode: z.string().length(2).optional(),
        emergencyContactName: z.string().optional(),
        emergencyContactPhone: z.preprocess(
          emptyToUndefined,
          z
            .string()
            .trim()
            .regex(DIGITS_ONLY_RE, 'Emergency contact phone must contain only numbers')
            .max(30)
            .optional(),
        ),
        emergencyContactRelation: z.string().optional(),
      })
      .optional(),
  })
  .strict();

export type CreateEmployeeDto = z.infer<typeof createEmployeeSchema>;

