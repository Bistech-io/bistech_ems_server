import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import * as argon2 from 'argon2';
import cookieParser from 'cookie-parser';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { AuthGuard } from './auth.guard.js';
import { AuthRateLimitGuard } from './guards/auth-rate-limit.guard.js';
import { PrismaService } from '../database/prisma.service.js';
import { MailService } from '../common/mail/mail.service.js';
import { HttpExceptionFilter } from '../common/filters/http-exception.filter.js';

describe('AuthController Forgot & Reset Password HTTP routes', () => {
  let app: INestApplication;
  let storedUser: {
    id: string;
    organizationId: string;
    username: string;
    email: string;
    displayName: string;
    passwordHash: string;
    accountStatus: string;
    passwordResetTokenHash: string | null;
    passwordResetExpiresAt: Date | null;
    passwordChangedAt: Date | null;
    failedLoginCount: number;
    lockedUntil: Date | null;
  };
  let sendMailSpy: ReturnType<typeof vi.fn>;
  let revokedSessionsCount: number;
  let otpChallenges: Array<{
    id: string;
    organizationId: string;
    userId: string;
    purpose: string;
    codeHash: string;
    attempts: number;
    maxAttempts: number;
    expiresAt: Date;
    consumedAt: Date | null;
    createdAt: Date;
  }>;
  let authTokens: Array<{
    id: string;
    organizationId: string;
    userId: string;
    purpose: string;
    tokenHash: string;
    expiresAt: Date;
    usedAt: Date | null;
  }>;

  beforeEach(async () => {
    revokedSessionsCount = 0;
    otpChallenges = [];
    authTokens = [];
    storedUser = {
      id: 'user-1',
      organizationId: 'org-1',
      username: 'siam',
      email: 'siam@bistech.io',
      displayName: 'Siam Rahman',
      passwordHash: await argon2.hash('OldPassword!1', { type: argon2.argon2id }),
      accountStatus: 'active',
      passwordResetTokenHash: null,
      passwordResetExpiresAt: null,
      passwordChangedAt: null,
      failedLoginCount: 0,
      lockedUntil: null,
    };

    sendMailSpy = vi.fn().mockResolvedValue(undefined);

    const prismaMock = {
      organization: {
        findUnique: vi.fn().mockResolvedValue({ id: 'org-1', slug: 'bistech' }),
      },
      user: {
        findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
          if (where.passwordResetTokenHash) {
            return storedUser.passwordResetTokenHash === where.passwordResetTokenHash
              ? storedUser
              : null;
          }
          if (where.email && where.email === storedUser.email) {
            return storedUser;
          }
          return null;
        }),
        findUnique: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
          if (where.id && where.id === storedUser.id) {
            return storedUser;
          }
          const orgUsername = where.organizationId_username as
            | { organizationId: string; username: string }
            | undefined;
          if (
            orgUsername &&
            orgUsername.organizationId === storedUser.organizationId &&
            orgUsername.username === storedUser.username
          ) {
            return storedUser;
          }
          return null;
        }),
        update: vi.fn(async ({ data }: { data: Partial<typeof storedUser> }) => {
          Object.assign(storedUser, data);
          return storedUser;
        }),
      },
      otpChallenge: {
        findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
          const createdAfter = (where.createdAt as { gte?: Date } | undefined)?.gte;
          const matches = otpChallenges.filter((c) => {
            if (where.userId && c.userId !== where.userId) return false;
            if (where.purpose && c.purpose !== where.purpose) return false;
            if (where.consumedAt === null && c.consumedAt !== null) return false;
            if (createdAfter && c.createdAt < createdAfter) return false;
            return true;
          });
          return matches[matches.length - 1] ?? null;
        }),
        count: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
          const createdAfter = (where.createdAt as { gte?: Date } | undefined)?.gte;
          return otpChallenges.filter((c) => {
            if (where.userId && c.userId !== where.userId) return false;
            if (where.purpose && c.purpose !== where.purpose) return false;
            if (createdAfter && c.createdAt < createdAfter) return false;
            return true;
          }).length;
        }),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const record = {
            id: `otp-${otpChallenges.length + 1}`,
            organizationId: data.organizationId as string,
            userId: data.userId as string,
            purpose: data.purpose as string,
            codeHash: data.codeHash as string,
            attempts: 0,
            maxAttempts: 5,
            expiresAt: data.expiresAt as Date,
            consumedAt: null,
            createdAt: new Date(),
          };
          otpChallenges.push(record);
          return record;
        }),
        update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const challenge = otpChallenges.find((c) => c.id === where.id);
          if (challenge) {
            Object.assign(challenge, data);
          }
          return challenge ?? null;
        }),
        updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
          let count = 0;
          for (const c of otpChallenges) {
            if (where.userId && c.userId !== where.userId) continue;
            if (where.consumedAt === null && c.consumedAt !== null) continue;
            Object.assign(c, data);
            count += 1;
          }
          return { count };
        }),
      },
      authToken: {
        findUnique: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
          if (where.tokenHash) {
            return authTokens.find((t) => t.tokenHash === where.tokenHash) ?? null;
          }
          return null;
        }),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const tokenRecord = {
            id: `token-${authTokens.length + 1}`,
            organizationId: data.organizationId as string,
            userId: data.userId as string,
            purpose: data.purpose as string,
            tokenHash: data.tokenHash as string,
            expiresAt: data.expiresAt as Date,
            usedAt: null,
          };
          authTokens.push(tokenRecord);
          return tokenRecord;
        }),
        update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const tokenRecord = authTokens.find((t) => t.id === where.id);
          if (tokenRecord) {
            Object.assign(tokenRecord, data);
          }
          return tokenRecord ?? null;
        }),
      },
      userSession: {
        updateMany: vi.fn(async () => {
          revokedSessionsCount += 1;
          return { count: 1 };
        }),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prismaMock)),
    } as unknown as PrismaService;

    const mailMock = {
      buildPasswordResetUrl: (rawToken: string) =>
        `https://ems.example.com/reset-password?token=${rawToken}`,
      sendPasswordResetEmail: sendMailSpy,
      sendPasswordResetOtpEmail: sendMailSpy,
    } as unknown as MailService;

    const moduleRef = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        AuthService,
        AuthGuard,
        AuthRateLimitGuard,
        { provide: PrismaService, useValue: prismaMock },
        { provide: MailService, useValue: mailMock },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('completes forgot-password -> verify-otp -> reset-password lifecycle with 200 OK, validates username/email match, enforces 5m OTP, clears token, revokes sessions, and rate-limits abuse', async () => {
    // 1. Unknown username returns 400 VALIDATION_ERROR
    const unknownRes = await request(app.getHttpServer())
      .post('/api/v1/auth/forgot-password')
      .set('x-forwarded-for', '198.51.100.10')
      .send({ username: 'nobody', email: 'nobody@bistech.io' })
      .expect(400);
    expect(unknownRes.body.error.code).toBe('VALIDATION_ERROR');
    expect(sendMailSpy).not.toHaveBeenCalled();

    // 2. Wrong email for existing username returns 400 VALIDATION_ERROR on email field
    const wrongEmailRes = await request(app.getHttpServer())
      .post('/api/v1/auth/forgot-password')
      .set('x-forwarded-for', '198.51.100.10')
      .send({ username: 'siam', email: 'wrong@bistech.io' })
      .expect(400);
    expect(wrongEmailRes.body.error.code).toBe('VALIDATION_ERROR');
    expect(wrongEmailRes.body.error.details[0].field).toBe('email');
    expect(sendMailSpy).not.toHaveBeenCalled();

    // 3. Matching username & email dispatches 6-digit OTP email valid for 5 minutes
    const beforeMs = Date.now();
    const knownRes = await request(app.getHttpServer())
      .post('/api/v1/auth/forgot-password')
      .set('x-forwarded-for', '198.51.100.11')
      .send({ username: 'siam', email: 'siam@bistech.io' })
      .expect(200);
    expect(knownRes.body.success).toBe(true);
    expect(sendMailSpy).toHaveBeenCalledTimes(1);

    const otpCall = sendMailSpy.mock.calls[0][0] as {
      to: string;
      otp: string;
      expiresInMinutes: number;
    };
    expect(otpCall.to).toBe('siam@bistech.io');
    expect(otpCall.otp).toMatch(/^\d{6}$/);
    expect(otpCall.expiresInMinutes).toBe(5);
    expect(otpChallenges).toHaveLength(1);
    expect(otpChallenges[0].expiresAt.getTime()).toBeGreaterThanOrEqual(beforeMs + 4 * 60 * 1000);
    expect(otpChallenges[0].expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 6 * 60 * 1000);

    // 4. Rejects wrong 6-digit OTP with 422 OTP_INVALID
    const wrongOtp = otpCall.otp === '000000' ? '111111' : '000000';
    const wrongOtpRes = await request(app.getHttpServer())
      .post('/api/v1/auth/verify-otp')
      .set('x-forwarded-for', '198.51.100.11')
      .send({ username: 'siam', email: 'siam@bistech.io', otp: wrongOtp })
      .expect(422);
    expect(wrongOtpRes.body.error.code).toBe('OTP_INVALID');
    expect(otpChallenges[0].attempts).toBe(1);

    // 5. Accepts valid 6-digit OTP -> consumes challenge and returns resetToken + cookie
    const verifyRes = await request(app.getHttpServer())
      .post('/api/v1/auth/verify-otp')
      .set('x-forwarded-for', '198.51.100.11')
      .send({ username: 'siam', email: 'siam@bistech.io', otp: otpCall.otp })
      .expect(200);
    expect(verifyRes.body.success).toBe(true);
    const resetToken: string = verifyRes.body.data.resetToken;
    expect(resetToken).toMatch(/^[a-f0-9]{64}$/);
    expect(otpChallenges[0].consumedAt).not.toBeNull();
    expect(authTokens).toHaveLength(1);

    // 6. Rejects weak password on reset-password with 400 VALIDATION_ERROR
    await request(app.getHttpServer())
      .post('/api/v1/auth/reset-password')
      .send({ token: resetToken, newPassword: 'weak' })
      .expect(400);

    // 7. Rejects wrong token with 401
    await request(app.getHttpServer())
      .post('/api/v1/auth/reset-password')
      .send({ token: 'wrong-token', newPassword: 'StrongPassword#2026' })
      .expect(401);

    // 8. Resets password cleanly, consumes AuthToken, revokes sessions
    const resetRes = await request(app.getHttpServer())
      .post('/api/v1/auth/reset-password')
      .send({ token: resetToken, newPassword: 'StrongPassword#2026' })
      .expect(200);
    expect(resetRes.body.success).toBe(true);
    expect(authTokens[0].usedAt).not.toBeNull();
    expect(await argon2.verify(storedUser.passwordHash, 'StrongPassword#2026')).toBe(true);
    expect(revokedSessionsCount).toBe(1);

    // 9. Rate limits >5 forgot-password requests from same IP with 429 RATE_LIMITED
    for (let i = 0; i < 5; i++) {
      await request(app.getHttpServer())
        .post('/api/v1/auth/forgot-password')
        .set('x-forwarded-for', '203.0.113.55')
        .send({ username: 'nobody', email: 'spam@bistech.io' })
        .expect(400);
    }
    const throttled = await request(app.getHttpServer())
      .post('/api/v1/auth/forgot-password')
      .set('x-forwarded-for', '203.0.113.55')
      .send({ username: 'nobody', email: 'spam@bistech.io' })
      .expect(429);
    expect(throttled.body.error.code).toBe('RATE_LIMITED');
  });
});
