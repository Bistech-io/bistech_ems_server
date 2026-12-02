import { z } from 'zod';

export const forgotPasswordSchema = z
  .object({
    username: z
      .string()
      .trim()
      .min(1, 'Username is required')
      .max(64, 'Username must be 64 characters or fewer'),
    email: z.string().trim().email('Valid email is required').max(254),
    organizationSlug: z.string().trim().toLowerCase().optional(),
  })
  .strict();

export type ForgotPasswordDto = z.infer<typeof forgotPasswordSchema>;

export const verifyOtpSchema = z
  .object({
    username: z
      .string()
      .trim()
      .min(1, 'Username is required')
      .max(64, 'Username must be 64 characters or fewer')
      .optional(),
    email: z.string().trim().email('Valid email is required').max(254),
    otp: z.string().trim().regex(/^\d{6}$/, 'OTP must be exactly 6 digits'),
    organizationSlug: z.string().trim().toLowerCase().optional(),
  })
  .strict();

export type VerifyOtpDto = z.infer<typeof verifyOtpSchema>;

export const strongPasswordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password cannot exceed 128 characters')
  .regex(/[a-z]/, 'Password must include at least one lowercase letter')
  .regex(/[A-Z]/, 'Password must include at least one uppercase letter')
  .regex(/[0-9]/, 'Password must include at least one number')
  .regex(/[^A-Za-z0-9]/, 'Password must include at least one special character');

export const resetPasswordSchema = z
  .object({
    token: z.string().trim().min(1, 'Reset token is required').max(256).optional(),
    newPassword: strongPasswordSchema,
    resetToken: z.string().trim().min(1).optional(),
    currentPassword: z.string().min(1).max(128).optional(),
  })
  .strict();

export type ResetPasswordDto = z.infer<typeof resetPasswordSchema>;

