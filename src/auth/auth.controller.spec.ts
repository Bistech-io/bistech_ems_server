import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import * as crypto from 'crypto';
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

  beforeEach(async () => {
    revokedSessionsCount = 0;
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
      authToken: {
        findUnique: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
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

  it('completes forgot-password -> reset-password lifecycle with 200 OK, validates username/email match, clears token, revokes sessions, and rate-limits abuse', async () => {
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

    // 3. Matching username & email triggers reset link email and stores hashed token
    const knownRes = await request(app.getHttpServer())
      .post('/api/v1/auth/forgot-password')
      .set('x-forwarded-for', '198.51.100.11')
      .send({ username: 'siam', email: 'siam@bistech.io' })
      .expect(200);
    expect(knownRes.body.success).toBe(true);
    expect(sendMailSpy).toHaveBeenCalledTimes(1);

    const resetUrl: string = sendMailSpy.mock.calls[0][0].resetUrl;
    const rawToken = new URL(resetUrl).searchParams.get('token')!;
    expect(rawToken).toMatch(/^[a-f0-9]{64}$/);
    expect(storedUser.passwordResetTokenHash).toBe(
      crypto.createHash('sha256').update(rawToken).digest('hex'),
    );

    // 4. Rejects weak password on reset-password with 400 VALIDATION_ERROR
    await request(app.getHttpServer())
      .post('/api/v1/auth/reset-password')
      .send({ token: rawToken, newPassword: 'weak' })
      .expect(400);

    // 5. Rejects wrong token with 401
    await request(app.getHttpServer())
      .post('/api/v1/auth/reset-password')
      .send({ token: 'wrong-token', newPassword: 'StrongPassword#2026' })
      .expect(401);

    // 6. Resets password cleanly, clears token, revokes sessions
    const resetRes = await request(app.getHttpServer())
      .post('/api/v1/auth/reset-password')
      .send({ token: rawToken, newPassword: 'StrongPassword#2026' })
      .expect(200);
    expect(resetRes.body.success).toBe(true);
    expect(storedUser.passwordResetTokenHash).toBeNull();
    expect(storedUser.passwordResetExpiresAt).toBeNull();
    expect(await argon2.verify(storedUser.passwordHash, 'StrongPassword#2026')).toBe(true);
    expect(revokedSessionsCount).toBe(1);

    // 7. Rate limits >5 forgot-password requests from same IP with 429 RATE_LIMITED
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
