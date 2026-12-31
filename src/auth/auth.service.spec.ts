import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  UnauthorizedException,
  UnprocessableEntityException,
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import * as argon2 from 'argon2';
import { AuthService } from './auth.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { MailService } from '../common/mail/mail.service.js';
import { AUTH_CONSTANTS } from './auth.constants.js';

describe('AuthService', () => {
  let authService: AuthService;
  let mockPrisma: any;
  let mockMailService: {
    buildPasswordResetUrl: ReturnType<typeof vi.fn>;
    sendPasswordResetEmail: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    mockPrisma = {
      organization: {
        findUnique: vi.fn(),
      },
      user: {
        findUnique: vi.fn(),
        findFirst: vi.fn(),
        update: vi.fn(),
      },
      userSession: {
        create: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
      },
        otpChallenge: {
        findFirst: vi.fn(),
        count: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
      },
      authToken: {
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      $transaction: vi.fn((callback: any) => callback(mockPrisma)),
    };

    mockMailService = {
      buildPasswordResetUrl: vi.fn(
        (rawToken: string) => `https://ems.example.com/reset-password?token=${rawToken}`,
      ),
      sendPasswordResetEmail: vi.fn().mockResolvedValue(undefined),
      sendPasswordResetOtpEmail: vi.fn().mockResolvedValue(undefined),
    };

    authService = new AuthService(
      mockPrisma as unknown as PrismaService,
      mockMailService as unknown as MailService,
    );
  });

  describe('login', () => {
    it('throws INVALID_CREDENTIALS if organization is not found', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue(null);

      await expect(
        authService.login({ username: 'admin', password: 'Password123!' }),
      ).rejects.toThrow(UnauthorizedException);

      expect(mockPrisma.organization.findUnique).toHaveBeenCalledWith({
        where: { slug: 'bistech' },
        select: { id: true },
      });
    });

    it('throws INVALID_CREDENTIALS if user is not found', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue({ id: 'org-1', slug: 'bistech' });
      mockPrisma.user.findUnique.mockResolvedValue(null);

      await expect(
        authService.login({ username: 'admin', password: 'Password123!' }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('throws ACCOUNT_LOCKED if user is currently locked', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue({ id: 'org-1', slug: 'bistech' });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        username: 'admin',
        lockedUntil: new Date(Date.now() + 10 * 60 * 1000),
        accountStatus: 'active',
      });

      await expect(
        authService.login({ username: 'admin', password: 'Password123!' }),
      ).rejects.toThrowError(
        expect.objectContaining({
          response: expect.objectContaining({ code: 'ACCOUNT_LOCKED' }),
        }),
      );
    });

    it('locks account for 15 minutes and throws ACCOUNT_LOCKED on 5th failed attempt', async () => {
      const hash = await argon2.hash('CorrectPassword123!');
      mockPrisma.organization.findUnique.mockResolvedValue({ id: 'org-1', slug: 'bistech' });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        username: 'admin',
        passwordHash: hash,
        failedLoginCount: 4,
        lockedUntil: null,
        accountStatus: 'active',
      });
      mockPrisma.user.update.mockResolvedValue({});

      const beforeMs = Date.now();
      await expect(
        authService.login({ username: 'admin', password: 'WrongPassword!' }),
      ).rejects.toThrowError(
        expect.objectContaining({
          response: expect.objectContaining({
            code: 'ACCOUNT_LOCKED',
            message: expect.stringMatching(/try again in 15 minutes/i),
          }),
        }),
      );
      const afterMs = Date.now();

      const updateCall = mockPrisma.user.update.mock.calls[0]?.[0];
      expect(updateCall).toMatchObject({
        where: { id: 'user-1' },
        data: {
          failedLoginCount: 5,
          lockedUntil: expect.any(Date),
        },
      });
      const lockMs = (updateCall.data.lockedUntil as Date).getTime();
      expect(lockMs).toBeGreaterThanOrEqual(beforeMs + 15 * 60 * 1000 - 1000);
      expect(lockMs).toBeLessThanOrEqual(afterMs + 15 * 60 * 1000 + 1000);
    });

    it('resets failedLoginCount after 15-minute lockout expires so user gets 5 fresh attempts', async () => {
      const hash = await argon2.hash('CorrectPassword123!');
      mockPrisma.organization.findUnique.mockResolvedValue({ id: 'org-1', slug: 'bistech' });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        username: 'admin',
        passwordHash: hash,
        failedLoginCount: 5,
        lockedUntil: new Date(Date.now() - 60 * 1000), // expired 1 minute ago
        accountStatus: 'active',
      });
      mockPrisma.user.update.mockResolvedValue({});

      await expect(
        authService.login({ username: 'admin', password: 'WrongPassword!' }),
      ).rejects.toThrowError(
        expect.objectContaining({
          response: expect.objectContaining({
            code: 'INVALID_CREDENTIALS',
            message: expect.stringMatching(/4 attempts remaining/i),
          }),
        }),
      );

      expect(mockPrisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: {
          failedLoginCount: 1,
          lockedUntil: null,
        },
      });
    });

    it('reports singular 1 attempt remaining before lockout on the 4th failed attempt', async () => {
      const hash = await argon2.hash('CorrectPassword123!');
      mockPrisma.organization.findUnique.mockResolvedValue({ id: 'org-1', slug: 'bistech' });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        username: 'admin',
        passwordHash: hash,
        failedLoginCount: 3,
        lockedUntil: null,
        accountStatus: 'active',
      });
      mockPrisma.user.update.mockResolvedValue({});

      await expect(
        authService.login({ username: 'admin', password: 'WrongPassword!' }),
      ).rejects.toThrowError(
        expect.objectContaining({
          response: expect.objectContaining({
            code: 'INVALID_CREDENTIALS',
            message: expect.stringMatching(/1 attempt remaining before a 15-minute lockout/i),
          }),
        }),
      );
    });

    it('allows successful login automatically once the 15-minute lockout has expired', async () => {
      const hash = await argon2.hash('Password123!');
      mockPrisma.organization.findUnique.mockResolvedValue({ id: 'org-1', slug: 'bistech' });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        username: 'admin',
        displayName: 'Admin User',
        email: 'admin@bistech.io',
        passwordHash: hash,
        failedLoginCount: 5,
        lockedUntil: new Date(Date.now() - 5 * 1000), // just expired
        accountStatus: 'active',
        employee: null,
        userRoles: [{ role: { id: 'role-1', name: 'super_admin' } }],
      });
      mockPrisma.user.update.mockResolvedValue({});
      mockPrisma.userSession.create.mockResolvedValue({ id: 'session-unlocked' });

      const result = await authService.login({
        username: 'admin',
        password: 'Password123!',
      });

      expect(result.accessToken).toBeDefined();
      expect(mockPrisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: {
          failedLoginCount: 0,
          lockedUntil: null,
          lastLoginAt: expect.any(Date),
        },
      });
    });

    it('succeeds with valid credentials, resets lockout, and returns session data', async () => {
      const hash = await argon2.hash('Password123!');
      mockPrisma.organization.findUnique.mockResolvedValue({ id: 'org-1', slug: 'bistech' });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        username: 'admin',
        displayName: 'Admin User',
        email: 'admin@bistech.io',
        passwordHash: hash,
        failedLoginCount: 1,
        lockedUntil: null,
        accountStatus: 'active',
        employee: null,
        userRoles: [
          {
            role: {
              id: 'role-1',
              name: 'super_admin',
              rolePermissions: [{ scope: 'org', permission: { key: 'user.read' } }],
            },
          },
        ],
      });
      mockPrisma.user.update.mockResolvedValue({});
      mockPrisma.userSession.create.mockResolvedValue({
        id: 'session-1',
      });

      const result = await authService.login({
        username: 'admin',
        password: 'Password123!',
      });

      expect(result.accessToken).toBeDefined();
      expect(result.refreshToken).toBeDefined();
      expect(result.csrfToken).toBeDefined();
      expect(result.authMeData.user.username).toBe('admin');
      expect(result.authMeData.roles).toEqual(['super_admin']);
      expect(result.authMeData.permissions).toEqual({ 'user.read': 'org' });

      expect(mockPrisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: {
          failedLoginCount: 0,
          lockedUntil: null,
          lastLoginAt: expect.any(Date),
        },
      });
    });

    it('orders roles by highest priority so promoted dept_head precedes employee', async () => {
      const hash = await argon2.hash('Password123!');
      mockPrisma.organization.findUnique.mockResolvedValue({ id: 'org-1', slug: 'bistech' });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-dh',
        username: 'demo_dept_head',
        displayName: 'Demo Department Head',
        email: 'dh@bistech.io',
        passwordHash: hash,
        failedLoginCount: 0,
        lockedUntil: null,
        accountStatus: 'active',
        employee: { id: 'emp-dh' },
        userRoles: [
          { role: { id: 'r-emp', name: 'employee' } },
          { role: { id: 'r-dh', name: 'dept_head' } },
        ],
      });
      mockPrisma.user.update.mockResolvedValue({});
      mockPrisma.userSession.create.mockResolvedValue({ id: 'session-dh' });

      const result = await authService.login({
        username: 'demo_dept_head',
        password: 'Password123!',
      });

      expect(result.authMeData.roles).toEqual(['dept_head', 'employee']);
    });
  });

  describe('refresh', () => {
    it('detects token reuse and revokes entire session family', async () => {
      mockPrisma.userSession.findUnique.mockResolvedValue({
        id: 'session-1',
        familyId: 'family-123',
        rotatedAt: new Date(),
        revokedAt: null,
        user: { accountStatus: 'active', userRoles: [] },
      });
      mockPrisma.userSession.updateMany.mockResolvedValue({});

      await expect(
        authService.refresh('some-used-token'),
      ).rejects.toThrow(UnauthorizedException);

      expect(mockPrisma.userSession.updateMany).toHaveBeenCalledWith({
        where: { familyId: 'family-123' },
        data: expect.objectContaining({
          revokedReason: 'reuse_detected',
        }),
      });
    });
  });

  describe('forgotPassword', () => {
    it('throws BadRequestException when org or username does not exist', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue({ id: 'org-1', slug: 'bistech' });
      mockPrisma.user.findUnique.mockResolvedValue(null);

      await expect(
        authService.forgotPassword({ username: 'unknown', email: 'unknown@bistech.com' }),
      ).rejects.toThrow(BadRequestException);
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
      expect(mockMailService.sendPasswordResetEmail).not.toHaveBeenCalled();
    });

    it('throws BadRequestException when email does not match username', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue({ id: 'org-1', slug: 'bistech' });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        organizationId: 'org-1',
        username: 'siam',
        email: 'user@bistech.com',
        accountStatus: 'active',
      });

      await expect(
        authService.forgotPassword({ username: 'siam', email: 'wrong@bistech.com' }),
      ).rejects.toThrowError(
        expect.objectContaining({
          response: expect.objectContaining({
            code: 'VALIDATION_ERROR',
            details: [{ field: 'email', message: 'Wrong email address provided for this username' }],
          }),
        }),
      );
      expect(mockPrisma.otpChallenge.create).not.toHaveBeenCalled();
      expect(mockMailService.sendPasswordResetOtpEmail).not.toHaveBeenCalled();
    });

    it('stores HMAC-SHA256 6-digit OTP hash with 5-min expiry and sends OTP email when username and email match', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue({ id: 'org-1', slug: 'bistech' });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        organizationId: 'org-1',
        username: 'siam',
        email: 'user@bistech.com',
        displayName: 'Test User',
        accountStatus: 'active',
      });
      mockPrisma.otpChallenge.findFirst.mockResolvedValue(null);
      mockPrisma.otpChallenge.count.mockResolvedValue(0);
      mockPrisma.otpChallenge.updateMany.mockResolvedValue({ count: 0 });
      mockPrisma.otpChallenge.create.mockResolvedValue({ id: 'otp-1' });

      const beforeMs = Date.now();
      const result = await authService.forgotPassword({
        username: 'Siam',
        email: 'USER@bistech.com',
      });
      expect(result.message).toContain('6-digit verification code has been sent');

      expect(mockMailService.sendPasswordResetOtpEmail).toHaveBeenCalledWith({
        to: 'user@bistech.com',
        recipientName: 'Test User',
        otp: expect.stringMatching(/^\d{6}$/),
        expiresInMinutes: 5,
      });

      const sentOtp = mockMailService.sendPasswordResetOtpEmail.mock.calls[0][0].otp as string;
      const expectedHash = crypto
        .createHmac('sha256', AUTH_CONSTANTS.JWT_SECRET)
        .update(sentOtp)
        .digest('hex');

      expect(mockPrisma.otpChallenge.updateMany).toHaveBeenCalledWith({
        where: {
          organizationId: 'org-1',
          userId: 'user-1',
          purpose: 'password_reset',
          consumedAt: null,
        },
        data: { consumedAt: expect.any(Date) },
      });

      expect(mockPrisma.otpChallenge.create).toHaveBeenCalledWith({
        data: {
          organizationId: 'org-1',
          userId: 'user-1',
          purpose: 'password_reset',
          codeHash: expectedHash,
          hmacKeyId: 'default',
          expiresAt: expect.any(Date),
        },
      });

      const storedExpiry = mockPrisma.otpChallenge.create.mock.calls[0][0].data.expiresAt as Date;
      expect(storedExpiry.getTime()).toBeGreaterThanOrEqual(beforeMs + 4 * 60 * 1000);
      expect(storedExpiry.getTime()).toBeLessThanOrEqual(Date.now() + 6 * 60 * 1000);
    });

    it('consumes OTP challenge and throws ServiceUnavailableException when email delivery fails', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue({ id: 'org-1', slug: 'bistech' });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        organizationId: 'org-1',
        username: 'siam',
        email: 'other@bistech.com',
        displayName: 'Test User',
        accountStatus: 'active',
      });
      mockPrisma.otpChallenge.findFirst.mockResolvedValue(null);
      mockPrisma.otpChallenge.count.mockResolvedValue(0);
      mockPrisma.otpChallenge.updateMany.mockResolvedValue({ count: 0 });
      mockPrisma.otpChallenge.create.mockResolvedValue({ id: 'otp-fail-1' });
      mockMailService.sendPasswordResetOtpEmail.mockRejectedValueOnce(
        new Error('You can only send testing emails to your own email address'),
      );

      await expect(
        authService.forgotPassword({ username: 'siam', email: 'other@bistech.com' }),
      ).rejects.toThrow(ServiceUnavailableException);

      expect(mockPrisma.otpChallenge.update).toHaveBeenLastCalledWith({
        where: { id: 'otp-fail-1' },
        data: { consumedAt: expect.any(Date) },
      });
    });

    it('respects 60s cooldown and does not re-issue OTP or email immediately', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue({ id: 'org-1', slug: 'bistech' });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        organizationId: 'org-1',
        username: 'siam',
        email: 'user@bistech.com',
        accountStatus: 'active',
      });
      mockPrisma.otpChallenge.findFirst.mockResolvedValue({ id: 'recent-otp-1' });

      const result = await authService.forgotPassword({
        username: 'siam',
        email: 'user@bistech.com',
      });
      expect(result.message).toContain('6-digit verification code has been sent');
      expect(mockPrisma.otpChallenge.create).not.toHaveBeenCalled();
      expect(mockMailService.sendPasswordResetOtpEmail).not.toHaveBeenCalled();
    });
  });

  describe('verifyOtp', () => {
    it('throws OTP_INVALID if user is not found', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue({ id: 'org-1', slug: 'bistech' });
      mockPrisma.user.findFirst = vi.fn().mockResolvedValue(null);

      await expect(
        authService.verifyOtp({ email: 'nobody@bistech.com', otp: '123456' }),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('throws OTP_INVALID on wrong OTP code and increments attempts', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue({ id: 'org-1', slug: 'bistech' });
      mockPrisma.user.findFirst = vi.fn().mockResolvedValue({
        id: 'user-1',
        organizationId: 'org-1',
        email: 'user@bistech.com',
        accountStatus: 'active',
      });

      const actualHash = crypto
        .createHmac('sha256', AUTH_CONSTANTS.JWT_SECRET)
        .update('654321')
        .digest('hex');

      mockPrisma.otpChallenge.findFirst.mockResolvedValue({
        id: 'challenge-1',
        codeHash: actualHash,
        attempts: 1,
        maxAttempts: 5,
        expiresAt: new Date(Date.now() + 60000),
      });

      await expect(
        authService.verifyOtp({ email: 'user@bistech.com', otp: '000000' }),
      ).rejects.toThrow(UnprocessableEntityException);

      expect(mockPrisma.otpChallenge.update).toHaveBeenCalledWith({
        where: { id: 'challenge-1' },
        data: { attempts: 2, consumedAt: null },
      });
    });

    it('consumes OTP challenge and returns reset token on correct OTP (including username lookup)', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue({ id: 'org-1', slug: 'bistech' });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        organizationId: 'org-1',
        username: 'siam',
        email: 'user@bistech.com',
        accountStatus: 'active',
      });

      const correctOtp = '123456';
      const actualHash = crypto
        .createHmac('sha256', AUTH_CONSTANTS.JWT_SECRET)
        .update(correctOtp)
        .digest('hex');

      mockPrisma.otpChallenge.findFirst.mockResolvedValue({
        id: 'challenge-1',
        codeHash: actualHash,
        attempts: 0,
        maxAttempts: 5,
        expiresAt: new Date(Date.now() + 60000),
      });

      mockPrisma.authToken.create.mockResolvedValue({});

      const result = await authService.verifyOtp({
        username: 'Siam',
        email: 'USER@bistech.com',
        otp: correctOtp,
      });

      expect(result.resetToken).toBeDefined();
      expect(typeof result.resetToken).toBe('string');
      expect(mockPrisma.user.findUnique).toHaveBeenCalledWith({
        where: {
          organizationId_username: {
            organizationId: 'org-1',
            username: 'siam',
          },
        },
      });
      expect(mockPrisma.otpChallenge.update).toHaveBeenCalledWith({
        where: { id: 'challenge-1' },
        data: { consumedAt: expect.any(Date) },
      });
      expect(mockPrisma.authToken.create).toHaveBeenCalled();
    });
  });

  describe('resetPassword', () => {
    it('throws UNAUTHORIZED if reset token is missing', async () => {
      await expect(
        authService.resetPassword({ newPassword: 'BrandNewPassword123!' }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('throws INVALID_TOKEN if reset token does not exist or expired', async () => {
      mockPrisma.authToken.findUnique.mockResolvedValue(null);

      await expect(
        authService.resetPassword(
          { newPassword: 'BrandNewPassword123!' },
          'invalid-raw-token',
        ),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('rejects expired or unknown passwordResetTokenHash link token', async () => {
      mockPrisma.user.findFirst.mockResolvedValue({
        id: 'user-1',
        organizationId: 'org-1',
        username: 'jdoe',
        displayName: 'Jane Doe',
        email: 'jane@bistech.com',
        accountStatus: 'active',
        passwordResetTokenHash: 'some-hash',
        passwordResetExpiresAt: new Date(Date.now() - 1000),
      });

      await expect(
        authService.resetPassword({
          token: 'expired-link-token',
          newPassword: 'BrandNewPassword123!',
        }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('resets password via email link token, clears reset fields in transaction, and revokes sessions', async () => {
      const rawToken = 'a'.repeat(64);
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

      mockPrisma.user.findFirst.mockResolvedValue({
        id: 'user-1',
        organizationId: 'org-1',
        username: 'jdoe',
        displayName: 'Jane Doe',
        email: 'jane@bistech.com',
        accountStatus: 'active',
        passwordResetTokenHash: tokenHash,
        passwordResetExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
      });

      const result = await authService.resetPassword({
        token: rawToken,
        newPassword: 'ValidStrongPassword#2026',
      });

      expect(result.message).toContain('Password reset successfully');
      expect(mockPrisma.user.findFirst).toHaveBeenCalledWith({
        where: { passwordResetTokenHash: tokenHash },
      });

      const updateCall = mockPrisma.user.update.mock.calls[0][0];
      expect(updateCall.where).toEqual({ id: 'user-1' });
      expect(updateCall.data).toEqual(
        expect.objectContaining({
          passwordResetTokenHash: null,
          passwordResetExpiresAt: null,
          passwordChangedAt: expect.any(Date),
          failedLoginCount: 0,
          lockedUntil: null,
          accountStatus: 'active',
        }),
      );
      expect(await argon2.verify(updateCall.data.passwordHash, 'ValidStrongPassword#2026')).toBe(true);

      expect(mockPrisma.userSession.updateMany).toHaveBeenCalledWith({
        where: {
          organizationId: 'org-1',
          userId: 'user-1',
          revokedAt: null,
        },
        data: expect.objectContaining({
          revokedReason: 'password_reset',
        }),
      });
    });

    it('resets password, updates user, marks token used, and revokes sessions', async () => {
      const rawToken = 'valid-reset-token-1234567890';
      mockPrisma.authToken.findUnique.mockResolvedValue({
        id: 'token-1',
        organizationId: 'org-1',
        userId: 'user-1',
        purpose: 'password_reset',
        usedAt: null,
        expiresAt: new Date(Date.now() + 60000),
      });

      const result = await authService.resetPassword(
        { newPassword: 'BrandNewPassword123!' },
        rawToken,
      );

      expect(result.message).toContain('Password reset successfully');
      expect(mockPrisma.authToken.update).toHaveBeenCalledWith({
        where: { id: 'token-1' },
        data: { usedAt: expect.any(Date) },
      });
      expect(mockPrisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: expect.objectContaining({
          failedLoginCount: 0,
          lockedUntil: null,
          accountStatus: 'active',
        }),
      });
      expect(mockPrisma.userSession.updateMany).toHaveBeenCalledWith({
        where: {
          organizationId: 'org-1',
          userId: 'user-1',
          revokedAt: null,
        },
        data: expect.objectContaining({
          revokedReason: 'user_revoke',
        }),
      });
    });

    it('refuses a signed-in guest changing the password', async () => {
      await expect(
        authService.resetPassword({ newPassword: 'BrandNewPassword123!' }, undefined, {
          userId: 'guest-1',
          organizationId: 'org-1',
          sessionId: 'sess-1',
          roles: ['guest'],
        }),
      ).rejects.toThrow(ForbiddenException);
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });

    it('resets password for authenticated user (first-login/logged-in session)', async () => {
      mockPrisma.user.findFirst.mockResolvedValue({
        id: 'user-1',
        organizationId: 'org-1',
        accountStatus: 'active',
      });

      const callerUser = {
        userId: 'user-1',
        organizationId: 'org-1',
        sessionId: 'a0000000-0000-0000-0000-000000000001',
        roles: ['employee'],
      };

      const result = await authService.resetPassword(
        { newPassword: 'BrandNewPassword123!' },
        undefined,
        callerUser,
      );

      expect(result.message).toContain('Password reset successfully');
      expect(mockPrisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: expect.objectContaining({
          failedLoginCount: 0,
          lockedUntil: null,
          accountStatus: 'active',
        }),
      });
      expect(mockPrisma.userSession.updateMany).toHaveBeenCalledWith({
        where: {
          organizationId: 'org-1',
          userId: 'user-1',
          id: { not: 'a0000000-0000-0000-0000-000000000001' },
          revokedAt: null,
        },
        data: expect.objectContaining({
          revokedReason: 'password_reset',
        }),
      });
    });

    it('validates currentPassword in resetPassword when provided for authenticated user', async () => {
      const oldHash = await argon2.hash('OldPassword123!', { type: argon2.argon2id });
      mockPrisma.user.findFirst.mockResolvedValue({
        id: 'user-1',
        organizationId: 'org-1',
        passwordHash: oldHash,
        accountStatus: 'active',
      });

      const callerUser = {
        userId: 'user-1',
        organizationId: 'org-1',
        sessionId: 'a0000000-0000-0000-0000-000000000001',
        roles: ['employee'],
      };

      // Fails with wrong currentPassword
      await expect(
        authService.resetPassword(
          { currentPassword: 'WrongPassword!', newPassword: 'BrandNewPassword123!' },
          undefined,
          callerUser,
        ),
      ).rejects.toThrow(BadRequestException);

      // Succeeds with correct currentPassword
      const result = await authService.resetPassword(
        { currentPassword: 'OldPassword123!', newPassword: 'BrandNewPassword123!' },
        undefined,
        callerUser,
      );
      expect(result.message).toContain('Password reset successfully');
    });
  });

  describe('changePassword', () => {
    it('successfully changes password when currentPassword is correct', async () => {
      const oldHash = await argon2.hash('CurrentSecret123!', { type: argon2.argon2id });
      mockPrisma.user.findFirst.mockResolvedValue({
        id: 'user-1',
        organizationId: 'org-1',
        username: 'johndoe',
        name: 'John Doe',
        email: 'john@bistech.com',
        passwordHash: oldHash,
        accountStatus: 'active',
      });

      const callerUser = {
        userId: 'user-1',
        organizationId: 'org-1',
        sessionId: 'a0000000-0000-0000-0000-000000000001',
        roles: ['employee'],
      };

      const result = await authService.changePassword(
        {
          currentPassword: 'CurrentSecret123!',
          newPassword: 'BrandNewSuperSecurePass456!',
        },
        callerUser,
      );

      expect(result.message).toBe('Password changed successfully');
      expect(mockPrisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: expect.objectContaining({
          failedLoginCount: 0,
          lockedUntil: null,
          accountStatus: 'active',
        }),
      });
      expect(mockPrisma.userSession.updateMany).toHaveBeenCalledWith({
        where: {
          organizationId: 'org-1',
          userId: 'user-1',
          id: { not: 'a0000000-0000-0000-0000-000000000001' },
          revokedAt: null,
        },
        data: expect.objectContaining({
          revokedReason: 'password_reset',
        }),
      });
    });

    it('rejects with INVALID_CREDENTIALS when current password is incorrect', async () => {
      const oldHash = await argon2.hash('CurrentSecret123!', { type: argon2.argon2id });
      mockPrisma.user.findFirst.mockResolvedValue({
        id: 'user-1',
        organizationId: 'org-1',
        username: 'johndoe',
        passwordHash: oldHash,
        accountStatus: 'active',
      });

      const callerUser = {
        userId: 'user-1',
        organizationId: 'org-1',
        sessionId: 'a0000000-0000-0000-0000-000000000001',
        roles: ['employee'],
      };

      await expect(
        authService.changePassword(
          {
            currentPassword: 'WrongPassword!',
            newPassword: 'BrandNewSuperSecurePass456!',
          },
          callerUser,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects when new password matches current password', async () => {
      const oldHash = await argon2.hash('CurrentSecret123!', { type: argon2.argon2id });
      mockPrisma.user.findFirst.mockResolvedValue({
        id: 'user-1',
        organizationId: 'org-1',
        username: 'johndoe',
        passwordHash: oldHash,
        accountStatus: 'active',
      });

      const callerUser = {
        userId: 'user-1',
        organizationId: 'org-1',
        sessionId: 'a0000000-0000-0000-0000-000000000001',
        roles: ['employee'],
      };

      await expect(
        authService.changePassword(
          {
            currentPassword: 'CurrentSecret123!',
            newPassword: 'CurrentSecret123!',
          },
          callerUser,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects when new password contains user identity tokens', async () => {
      const oldHash = await argon2.hash('CurrentSecret123!', { type: argon2.argon2id });
      mockPrisma.user.findFirst.mockResolvedValue({
        id: 'user-1',
        organizationId: 'org-1',
        username: 'johndoe',
        name: 'John Doe',
        email: 'john@bistech.com',
        passwordHash: oldHash,
        accountStatus: 'active',
      });

      const callerUser = {
        userId: 'user-1',
        organizationId: 'org-1',
        sessionId: 'a0000000-0000-0000-0000-000000000001',
        roles: ['employee'],
      };

      await expect(
        authService.changePassword(
          {
            currentPassword: 'CurrentSecret123!',
            newPassword: 'SecretJohnPass123!',
          },
          callerUser,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
