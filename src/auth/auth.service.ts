import {
  Injectable,
  Optional,
  UnauthorizedException,
  BadRequestException,
  ForbiddenException,
  UnprocessableEntityException,
  ServiceUnavailableException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import * as argon2 from 'argon2';
import * as jose from 'jose';
import { RevokedReason } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import { MailService } from '../common/mail/mail.service.js';
import { runInBackground } from '../common/utils/background.util.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { AUTH_CONSTANTS } from './auth.constants.js';
import type { AuthenticatedUser } from './auth.guard.js';
import { mergeRolePermissionGrants } from './permission.utils.js';
import { isGuestRole, sortRolesByPriority } from './role.utils.js';
import { LoginDto } from './dto/login.dto.js';
import {
  ForgotPasswordDto,
  VerifyOtpDto,
  ResetPasswordDto,
} from './dto/reset-password.dto.js';
import { ChangePasswordDto } from './dto/change-password.dto.js';

export interface UserAuthMeData {
  user: {
    id: string;
    username: string;
    email?: string;
    name: string;
    accountStatus: string;
  };
  employeeId: string | null;
  roles: string[];
  permissions: Record<string, string>;
  csrfToken: string;
}

const ROLE_WITH_GRANTS_SELECT = {
  role: {
    select: {
      id: true,
      name: true,
      rolePermissions: {
        select: { scope: true, permission: { select: { key: true } } },
      },
    },
  },
} as const;

type RoleWithGrants = {
  role: {
    name: string;
    rolePermissions?: Array<{ scope: string; permission: { key: string } }>;
  };
};

function resolveRolesAndPermissions(userRoles: RoleWithGrants[]): {
  roles: string[];
  permissions: Record<string, string>;
} {
  return {
    roles: sortRolesByPriority(userRoles.map((ur) => ur.role.name)),
    permissions: mergeRolePermissionGrants(
      userRoles.flatMap((ur) => ur.role.rolePermissions ?? []),
    ),
  };
}

@Injectable()
export class AuthService {
  private readonly jwtSecretBytes = new TextEncoder().encode(AUTH_CONSTANTS.JWT_SECRET);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly mailService: MailService = new MailService(),
  ) {}

  async login(
    dto: LoginDto,
    ipAddress?: string,
    userAgent?: string,
  ): Promise<{
    accessToken: string;
    refreshToken: string;
    csrfToken: string;
    authMeData: UserAuthMeData;
  }> {
    const username = dto.username.trim().toLowerCase();
    const orgSlug = dto.organizationSlug?.trim().toLowerCase() || 'bistech';

    // 1. Resolve organization
    const org = await this.prisma.organization.findUnique({
      where: { slug: orgSlug },
      select: { id: true },
    });

    if (!org) {
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid username or password',
      });
    }

    // 2. Query user by (organizationId, username)
    const user = await this.prisma.user.findUnique({
      where: {
        organizationId_username: {
          organizationId: org.id,
          username,
        },
      },
      include: {
        employee: { select: { id: true } },
        userRoles: { select: ROLE_WITH_GRANTS_SELECT },
      },
    });

    if (!user) {
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid username or password',
      });
    }

    // 3. Lockout check
    const lockCheckNow = new Date();
    if (user.lockedUntil && user.lockedUntil > lockCheckNow) {
      throw new UnauthorizedException({
        code: 'ACCOUNT_LOCKED',
        message: this.buildAccountLockedMessage(user.lockedUntil, lockCheckNow),
      });
    }

    if (user.accountStatus !== 'active' || !user.passwordHash) {
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid username or password',
      });
    }

    // 4. Verify password
    let passwordMatches = false;
    try {
      passwordMatches = await argon2.verify(user.passwordHash, dto.password);
    } catch {
      passwordMatches = false;
    }

    if (!passwordMatches) {
      const attemptNow = new Date();
      // Reset the failed counter once an earlier lockout expires (or if count already reached max)
      // so the user gets a fresh 5-attempt window instead of re-locking on the first wrong try.
      const hasExpiredLock = Boolean(user.lockedUntil && user.lockedUntil <= attemptNow);
      const effectiveFailedCount =
        hasExpiredLock ||
        (user.failedLoginCount ?? 0) >= AUTH_CONSTANTS.MAX_FAILED_LOGIN_ATTEMPTS
          ? 0
          : (user.failedLoginCount ?? 0);
      const nextFailedCount = effectiveFailedCount + 1;
      const isLocking = nextFailedCount >= AUTH_CONSTANTS.MAX_FAILED_LOGIN_ATTEMPTS;
      const lockedUntil = isLocking
        ? new Date(attemptNow.getTime() + AUTH_CONSTANTS.LOCKOUT_DURATION_MS)
        : null;

      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          failedLoginCount: nextFailedCount,
          lockedUntil,
        },
      });

      if (isLocking && lockedUntil) {
        await NotificationsService.emitNotifications(this.prisma, {
          organizationId: user.organizationId,
          events: [
            {
              userId: user.id,
              type: 'auth.account_locked',
              title: 'Security alert: Account temporarily locked',
              body: 'Locked for 15 minutes after 5 consecutive failed sign-in attempts.',
              payload: { href: '/account/profile' },
              dedupeKey: `auth.account_locked:${user.id}:${lockedUntil.getTime()}`,
            },
          ],
        });

        if (user.email && typeof this.mailService?.sendSecurityAlertEmail === 'function') {
          await runInBackground('Security alert email', () =>
            this.mailService.sendSecurityAlertEmail({
              to: user.email,
              recipientName: user.displayName,
              subject: 'BisTech EMS Security Alert: Account Temporarily Locked',
              heading: 'Temporary Account Lockout',
              summary:
                'Your BisTech EMS account has been temporarily locked for 15 minutes after 5 consecutive failed login attempts.',
              detail:
                'If you did not attempt to sign in, reset your password after the lockout expires or contact an administrator.',
            }),
          );
        }

        throw new UnauthorizedException({
          code: 'ACCOUNT_LOCKED',
          message: this.buildAccountLockedMessage(lockedUntil, attemptNow),
        });
      }

      const remainingAttempts = Math.max(
        1,
        AUTH_CONSTANTS.MAX_FAILED_LOGIN_ATTEMPTS - nextFailedCount,
      );
      const lockoutMinutes = Math.round(AUTH_CONSTANTS.LOCKOUT_DURATION_MS / 60_000);
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: `Invalid username or password. ${remainingAttempts} attempt${remainingAttempts === 1 ? '' : 's'} remaining before a ${lockoutMinutes}-minute lockout.`,
      });
    }

    // 5. Create session, resetting the lockout counters alongside it
    const rawRefreshToken = crypto.randomBytes(32).toString('hex');
    const refreshTokenHash = crypto.createHash('sha256').update(rawRefreshToken).digest('hex');
    const familyId = crypto.randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + AUTH_CONSTANTS.COOKIE_REFRESH_MAX_AGE_MS);
    const absoluteExpiresAt = new Date(
      now.getTime() + AUTH_CONSTANTS.ABSOLUTE_SESSION_DAYS * 24 * 60 * 60 * 1000,
    );

    const [session] = await Promise.all([
      this.prisma.userSession.create({
        data: {
          organizationId: org.id,
          userId: user.id,
          familyId,
          refreshTokenHash,
          ipAddress: ipAddress || null,
          userAgent: userAgent || null,
          expiresAt,
          absoluteExpiresAt,
        },
      }),
      this.prisma.user.update({
        where: { id: user.id },
        data: {
          failedLoginCount: 0,
          lockedUntil: null,
          lastLoginAt: now,
        },
      }),
    ]);

    // 6. Generate CSRF token & Access Token
    const csrfToken = crypto.randomBytes(24).toString('hex');
    const { roles: roleNames, permissions } = resolveRolesAndPermissions(user.userRoles);

    const accessToken = await this.signAccessToken({
      sub: user.id,
      orgId: org.id,
      sessionId: session.id,
      roles: roleNames,
    });

    const authMeData: UserAuthMeData = {
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        name: user.displayName,
        accountStatus: user.accountStatus,
      },
      employeeId: user.employee?.id ?? null,
      roles: roleNames,
      permissions,
      csrfToken,
    };

    return {
      accessToken,
      refreshToken: rawRefreshToken,
      csrfToken,
      authMeData,
    };
  }

  async refresh(
    rawRefreshToken: string,
    ipAddress?: string,
    userAgent?: string,
  ): Promise<{
    accessToken: string;
    refreshToken: string;
    csrfToken: string;
    authMeData: UserAuthMeData;
  }> {
    if (!rawRefreshToken) {
      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'Refresh token is required',
      });
    }

    const refreshTokenHash = crypto.createHash('sha256').update(rawRefreshToken).digest('hex');

    const session = await this.prisma.userSession.findUnique({
      where: { refreshTokenHash },
      include: {
        user: {
          include: {
            employee: { select: { id: true } },
            userRoles: { select: ROLE_WITH_GRANTS_SELECT },
          },
        },
      },
    });

    if (!session) {
      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'Invalid refresh token',
      });
    }

    // Reuse detection: if this session was already rotated or revoked, invalidate entire family!
    if (session.revokedAt || session.rotatedAt) {
      await this.prisma.userSession.updateMany({
        where: { familyId: session.familyId },
        data: {
          revokedAt: new Date(),
          revokedReason: RevokedReason.reuse_detected,
        },
      });

      if (session.user?.id && session.organizationId) {
        await NotificationsService.emitNotifications(this.prisma, {
          organizationId: session.organizationId,
          events: [
            {
              userId: session.user.id,
              type: 'auth.session_compromised',
              title: 'Security alert: Session revoked',
              body: 'Suspicious refresh token reuse was detected and active sessions were signed out.',
              payload: { href: '/account/profile' },
              dedupeKey: `auth.session_compromised:${session.familyId}:${Date.now()}`,
            },
          ],
        });

        if (
          session.user.email &&
          typeof this.mailService?.sendSecurityAlertEmail === 'function'
        ) {
          await runInBackground('Security alert email', () =>
            this.mailService.sendSecurityAlertEmail({
              to: session.user.email,
              recipientName: session.user.displayName,
              subject: 'BisTech EMS Security Alert: Suspicious Session Activity',
              heading: 'All Active Sessions Were Revoked',
              summary:
                'We detected reuse of a previously rotated session token and revoked your session family as a precaution.',
              detail: 'Please sign in again and change your password if you do not recognize this activity.',
            }),
          );
        }
      }

      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'Session revoked due to token reuse detection',
      });
    }

    const now = new Date();
    if (session.expiresAt < now || session.absoluteExpiresAt < now) {
      await this.prisma.userSession.update({
        where: { id: session.id },
        data: {
          revokedAt: now,
          revokedReason: RevokedReason.logout,
        },
      });
      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'Session has expired',
      });
    }

    if (session.user.accountStatus !== 'active') {
      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'User account is not active',
      });
    }

    // Mark current session rotated
    await this.prisma.userSession.update({
      where: { id: session.id },
      data: { rotatedAt: now },
    });

    // Create new session in same family
    const newRawRefreshToken = crypto.randomBytes(32).toString('hex');
    const newRefreshTokenHash = crypto.createHash('sha256').update(newRawRefreshToken).digest('hex');
    const newExpiresAt = new Date(now.getTime() + AUTH_CONSTANTS.COOKIE_REFRESH_MAX_AGE_MS);
    // Bounded by absoluteExpiresAt
    const finalExpiresAt = newExpiresAt < session.absoluteExpiresAt ? newExpiresAt : session.absoluteExpiresAt;

    const newSession = await this.prisma.userSession.create({
      data: {
        organizationId: session.organizationId,
        userId: session.userId,
        familyId: session.familyId,
        refreshTokenHash: newRefreshTokenHash,
        ipAddress: ipAddress || session.ipAddress,
        userAgent: userAgent || session.userAgent,
        expiresAt: finalExpiresAt,
        absoluteExpiresAt: session.absoluteExpiresAt,
      },
    });

    const csrfToken = crypto.randomBytes(24).toString('hex');
    const { roles: roleNames, permissions } = resolveRolesAndPermissions(
      session.user.userRoles,
    );

    const accessToken = await this.signAccessToken({
      sub: session.user.id,
      orgId: session.organizationId,
      sessionId: newSession.id,
      roles: roleNames,
    });

    const authMeData: UserAuthMeData = {
      user: {
        id: session.user.id,
        username: session.user.username,
        email: session.user.email,
        name: session.user.displayName,
        accountStatus: session.user.accountStatus,
      },
      employeeId: session.user.employee?.id ?? null,
      roles: roleNames,
      permissions,
      csrfToken,
    };

    return {
      accessToken,
      refreshToken: newRawRefreshToken,
      csrfToken,
      authMeData,
    };
  }

  async logout(rawRefreshToken?: string): Promise<void> {
    if (!rawRefreshToken) return;

    const refreshTokenHash = crypto.createHash('sha256').update(rawRefreshToken).digest('hex');
    const session = await this.prisma.userSession.findUnique({
      where: { refreshTokenHash },
    });

    if (session && !session.revokedAt) {
      await this.prisma.userSession.update({
        where: { id: session.id },
        data: {
          revokedAt: new Date(),
          revokedReason: RevokedReason.logout,
        },
      });
    }
  }

  async getMe(userId: string, organizationId: string, csrfToken: string): Promise<UserAuthMeData> {
    const user = await this.prisma.user.findUnique({
      where: {
        organizationId_id: {
          organizationId,
          id: userId,
        },
      },
      include: {
        employee: { select: { id: true } },
        userRoles: { select: ROLE_WITH_GRANTS_SELECT },
      },
    });

    if (!user || user.accountStatus !== 'active') {
      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'User session invalid',
      });
    }

    const { roles: roleNames, permissions } = resolveRolesAndPermissions(user.userRoles);

    return {
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        name: user.displayName,
        accountStatus: user.accountStatus,
      },
      employeeId: user.employee?.id ?? null,
      roles: roleNames,
      permissions,
      csrfToken,
    };
  }

  async signAccessToken(payload: Record<string, unknown>): Promise<string> {
    return await new jose.SignJWT(payload)
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime(AUTH_CONSTANTS.JWT_EXPIRES_IN)
      .sign(this.jwtSecretBytes);
  }

  async verifyAccessToken(token: string): Promise<jose.JWTPayload & { sub: string; orgId: string; sessionId: string; roles: string[] }> {
    try {
      const { payload } = await jose.jwtVerify(token, this.jwtSecretBytes);
      return payload as any;
    } catch (err: any) {
      if (err?.code === 'ERR_JWT_EXPIRED') {
        throw new UnauthorizedException({
          code: 'TOKEN_EXPIRED',
          message: 'Access token expired',
        });
      }
      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'Invalid access token',
      });
    }
  }

  async forgotPassword(
    dto: ForgotPasswordDto,
    _ipAddress?: string,
  ): Promise<{ message: string }> {
    const username = dto.username.trim().toLowerCase();
    const email = dto.email.trim().toLowerCase();
    const orgSlug = dto.organizationSlug?.trim().toLowerCase() || 'bistech';

    const org = await this.prisma.organization.findUnique({
      where: { slug: orgSlug },
      select: { id: true },
    });

    if (!org) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'No active account found for this username',
        details: [{ field: 'username', message: 'No active account found for this username' }],
      });
    }

    const user = await this.prisma.user.findUnique({
      where: {
        organizationId_username: {
          organizationId: org.id,
          username,
        },
      },
    });

    if (!user || (user.accountStatus !== 'active' && user.accountStatus !== 'invited')) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'No active account found for this username',
        details: [{ field: 'username', message: 'No active account found for this username' }],
      });
    }

    if (user.email.trim().toLowerCase() !== email) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Wrong email address provided for this username',
        details: [{ field: 'email', message: 'Wrong email address provided for this username' }],
      });
    }

    const successMessage = 'A 6-digit verification code has been sent to your email address.';

    // Prevent rapid repeated emails within cooldown (60s)
    const recentChallenge = await this.prisma.otpChallenge.findFirst({
      where: {
        organizationId: org.id,
        userId: user.id,
        purpose: 'password_reset',
        consumedAt: null,
        createdAt: { gte: new Date(Date.now() - AUTH_CONSTANTS.OTP_COOLDOWN_MS) },
      },
    });
    if (recentChallenge) {
      return { message: successMessage };
    }

    // Check hourly cap (max 5 per hour per user)
    const hourlyCount = await this.prisma.otpChallenge.count({
      where: {
        organizationId: org.id,
        userId: user.id,
        purpose: 'password_reset',
        createdAt: { gte: new Date(Date.now() - 60 * 60 * 1000) },
      },
    });
    if (hourlyCount >= 5) {
      return { message: successMessage };
    }

    // Invalidate any prior unconsumed OTPs for this user
    await this.prisma.otpChallenge.updateMany({
      where: {
        organizationId: org.id,
        userId: user.id,
        purpose: 'password_reset',
        consumedAt: null,
      },
      data: { consumedAt: new Date() },
    });

    // Generate cryptographically secure 6-digit OTP valid for 5 minutes
    const otpCode = crypto.randomInt(100000, 1000000).toString();
    const codeHash = crypto
      .createHmac('sha256', AUTH_CONSTANTS.JWT_SECRET)
      .update(otpCode)
      .digest('hex');

    const createdChallenge = await this.prisma.otpChallenge.create({
      data: {
        organizationId: org.id,
        userId: user.id,
        purpose: 'password_reset',
        codeHash,
        hmacKeyId: 'default',
        expiresAt: new Date(Date.now() + AUTH_CONSTANTS.OTP_TTL_MS),
      },
    });

    try {
      await this.mailService.sendPasswordResetOtpEmail({
        to: user.email,
        recipientName: user.displayName,
        otp: otpCode,
        expiresInMinutes: Math.round(AUTH_CONSTANTS.OTP_TTL_MS / 60_000),
      });
    } catch (err) {
      if (createdChallenge?.id) {
        await this.prisma.otpChallenge.update({
          where: { id: createdChallenge.id },
          data: { consumedAt: new Date() },
        });
      }
      const detail = err instanceof Error ? err.message : 'Email provider rejected the request';
      console.error('[Auth] Failed to dispatch password reset OTP email:', err);
      throw new ServiceUnavailableException({
        code: 'SERVICE_UNAVAILABLE',
        message: `Unable to send verification code: ${detail}`,
      });
    }

    return { message: successMessage };
  }

  async verifyOtp(dto: VerifyOtpDto): Promise<{ resetToken: string }> {
    const email = dto.email.trim().toLowerCase();
    const orgSlug = dto.organizationSlug?.trim().toLowerCase() || 'bistech';

    const org = await this.prisma.organization.findUnique({
      where: { slug: orgSlug },
      select: { id: true },
    });

    if (!org) {
      throw new UnprocessableEntityException({
        code: 'OTP_INVALID',
        message: 'Invalid or expired 6-digit verification code',
      });
    }

    const user = dto.username?.trim()
      ? await this.prisma.user.findUnique({
          where: {
            organizationId_username: {
              organizationId: org.id,
              username: dto.username.trim().toLowerCase(),
            },
          },
        })
      : await this.prisma.user.findFirst({
          where: {
            organizationId: org.id,
            email,
          },
        });

    if (
      !user ||
      user.email.trim().toLowerCase() !== email ||
      (user.accountStatus !== 'active' && user.accountStatus !== 'invited')
    ) {
      throw new UnprocessableEntityException({
        code: 'OTP_INVALID',
        message: 'Invalid or expired 6-digit verification code',
      });
    }

    const challenge = await this.prisma.otpChallenge.findFirst({
      where: {
        organizationId: org.id,
        userId: user.id,
        purpose: 'password_reset',
        consumedAt: null,
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!challenge || challenge.expiresAt < new Date()) {
      if (challenge && challenge.expiresAt < new Date()) {
        await this.prisma.otpChallenge.update({
          where: { id: challenge.id },
          data: { consumedAt: new Date() },
        });
      }
      throw new UnprocessableEntityException({
        code: 'OTP_INVALID',
        message: 'Verification code has expired. Please request a new 6-digit code.',
      });
    }

    if (challenge.attempts >= challenge.maxAttempts) {
      throw new UnprocessableEntityException({
        code: 'OTP_INVALID',
        message: 'Too many invalid attempts. Please request a new 6-digit code.',
      });
    }

    const candidateHash = crypto
      .createHmac('sha256', AUTH_CONSTANTS.JWT_SECRET)
      .update(dto.otp)
      .digest('hex');

    const matches = crypto.timingSafeEqual(
      Buffer.from(candidateHash, 'hex'),
      Buffer.from(challenge.codeHash, 'hex'),
    );

    if (!matches) {
      const nextAttempts = challenge.attempts + 1;
      const isExhausted = nextAttempts >= challenge.maxAttempts;
      await this.prisma.otpChallenge.update({
        where: { id: challenge.id },
        data: {
          attempts: nextAttempts,
          consumedAt: isExhausted ? new Date() : null,
        },
      });

      const remaining = Math.max(0, challenge.maxAttempts - nextAttempts);
      throw new UnprocessableEntityException({
        code: 'OTP_INVALID',
        message:
          remaining > 0
            ? `Invalid 6-digit verification code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
            : 'Too many invalid attempts. Please request a new 6-digit code.',
      });
    }

    // Mark challenge consumed
    await this.prisma.otpChallenge.update({
      where: { id: challenge.id },
      data: { consumedAt: new Date() },
    });

    // Issue single-use 15 min reset token
    const rawResetToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawResetToken).digest('hex');

    await this.prisma.authToken.create({
      data: {
        organizationId: org.id,
        userId: user.id,
        purpose: 'password_reset',
        tokenHash,
        expiresAt: new Date(Date.now() + AUTH_CONSTANTS.RESET_TOKEN_TTL_MS),
      },
    });

    return { resetToken: rawResetToken };
  }

  async resetPassword(
    dto: ResetPasswordDto,
    tokenFromCookie?: string,
    callerUser?: AuthenticatedUser,
  ): Promise<{ message: string }> {
    const rawToken = dto.token || dto.resetToken || tokenFromCookie;

    // Flow 1: Reset via password-reset link token (User.passwordResetTokenHash) or OTP token (AuthToken)
    if (rawToken) {
      this.validatePasswordStrength(dto.newPassword);

      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      const userByResetToken = await this.prisma.user.findFirst({
        where: { passwordResetTokenHash: tokenHash },
      });

      if (userByResetToken) {
        if (
          !userByResetToken.passwordResetExpiresAt ||
          userByResetToken.passwordResetExpiresAt < new Date()
        ) {
          throw new UnauthorizedException({
            code: 'INVALID_TOKEN',
            message: 'Password reset link is invalid or has expired',
          });
        }

        if (
          userByResetToken.accountStatus !== 'active' &&
          userByResetToken.accountStatus !== 'invited'
        ) {
          throw new UnauthorizedException({
            code: 'INVALID_TOKEN',
            message: 'Password reset link is invalid or has expired',
          });
        }

        this.validatePasswordIdentityRules(dto.newPassword, {
          username: userByResetToken.username,
          name: userByResetToken.displayName,
          email: userByResetToken.email,
        });

        const passwordHash = await argon2.hash(dto.newPassword, {
          type: argon2.argon2id,
        });

        await this.prisma.$transaction(async (tx) => {
          // 1. Update password, clear lockout & reset token fields
          await tx.user.update({
            where: { id: userByResetToken.id },
            data: {
              passwordHash,
              passwordChangedAt: new Date(),
              passwordResetTokenHash: null,
              passwordResetExpiresAt: null,
              failedLoginCount: 0,
              lockedUntil: null,
              accountStatus: 'active',
            },
          });

          // 2. Invalidate all existing sessions / refresh tokens
          await tx.userSession.updateMany({
            where: {
              organizationId: userByResetToken.organizationId,
              userId: userByResetToken.id,
              revokedAt: null,
            },
            data: {
              revokedAt: new Date(),
              revokedReason: 'password_reset',
            },
          });
        });

        await this.notifyPasswordChanged(
          userByResetToken.organizationId,
          {
            id: userByResetToken.id,
            email: userByResetToken.email,
            displayName: userByResetToken.displayName,
          },
          'Password was reset via verification flow.',
        );

        return { message: 'Password reset successfully' };
      }

      const authToken = await this.prisma.authToken.findUnique({
        where: { tokenHash },
      });

      if (
        !authToken ||
        authToken.usedAt ||
        authToken.expiresAt < new Date() ||
        authToken.purpose !== 'password_reset'
      ) {
        throw new UnauthorizedException({
          code: 'INVALID_TOKEN',
          message: 'Password reset token is invalid or has expired',
        });
      }

      const user = await this.prisma.user.findUnique({
        where: { id: authToken.userId },
      });

      if (user) {
        this.validatePasswordIdentityRules(dto.newPassword, {
          username: user.username,
          name: user.displayName,
          email: user.email,
        });
      }

      const passwordHash = await argon2.hash(dto.newPassword, {
        type: argon2.argon2id,
      });

      await this.prisma.$transaction(async (tx) => {
        // 1. Consume token
        await tx.authToken.update({
          where: { id: authToken.id },
          data: { usedAt: new Date() },
        });

        // 2. Update user credentials & clear lockout
        await tx.user.update({
          where: { id: authToken.userId },
          data: {
            passwordHash,
            passwordChangedAt: new Date(),
            passwordResetTokenHash: null,
            passwordResetExpiresAt: null,
            failedLoginCount: 0,
            lockedUntil: null,
            accountStatus: 'active',
          },
        });

        // 3. Revoke all active sessions
        await tx.userSession.updateMany({
          where: {
            organizationId: authToken.organizationId,
            userId: authToken.userId,
            revokedAt: null,
          },
          data: {
            revokedAt: new Date(),
            revokedReason: 'user_revoke',
          },
        });
      });

      await this.notifyPasswordChanged(
        authToken.organizationId,
        {
          id: authToken.userId,
          email: user?.email,
          displayName: user?.displayName,
        },
        'Password was reset using a recovery link.',
      );

      return { message: 'Password reset successfully' };
    }

    // Flow 2: Authenticated user (first-login setup or logged-in password update)
    if (callerUser) {
      // This route is public, so AuthGuard's guest check does not cover it.
      if (isGuestRole(callerUser.roles)) {
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message: 'Guest accounts are view-only and cannot make changes',
        });
      }

      this.validatePasswordStrength(dto.newPassword);

      const user = await this.prisma.user.findFirst({
        where: {
          id: callerUser.userId,
          organizationId: callerUser.organizationId,
        },
      });

      if (!user) {
        throw new UnauthorizedException({
          code: 'UNAUTHENTICATED',
          message: 'User not found in organization',
        });
      }

      if (dto.currentPassword) {
        let passwordMatches = false;
        try {
          if (user.passwordHash) {
            passwordMatches = await argon2.verify(user.passwordHash, dto.currentPassword);
          }
        } catch {
          passwordMatches = false;
        }

        if (!passwordMatches) {
          throw new BadRequestException({
            code: 'INVALID_CREDENTIALS',
            message: 'Current password is incorrect',
          });
        }

        if (dto.currentPassword === dto.newPassword) {
          throw new BadRequestException({
            code: 'BAD_REQUEST',
            message: 'New password cannot be the same as your current password',
          });
        }
      }

      this.validatePasswordIdentityRules(dto.newPassword, {
        username: user.username,
        name: user.displayName,
        email: user.email,
      });

      const passwordHash = await argon2.hash(dto.newPassword, {
        type: argon2.argon2id,
      });

      await this.prisma.$transaction(async (tx) => {
        // 1. Update user credentials & clear lockout
        await tx.user.update({
          where: { id: user.id },
          data: {
            passwordHash,
            passwordChangedAt: new Date(),
            passwordResetTokenHash: null,
            passwordResetExpiresAt: null,
            failedLoginCount: 0,
            lockedUntil: null,
            accountStatus: 'active',
          },
        });

        // 2. Revoke other sessions (if any), preserving current session for immediate operations (e.g. check-in)
        const isSessionUuid =
          callerUser.sessionId &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            callerUser.sessionId,
          );

        await tx.userSession.updateMany({
          where: {
            organizationId: callerUser.organizationId,
            userId: user.id,
            ...(isSessionUuid ? { id: { not: callerUser.sessionId } } : {}),
            revokedAt: null,
          },
          data: {
            revokedAt: new Date(),
            revokedReason: 'password_reset',
          },
        });
      });

      await this.notifyPasswordChanged(
        callerUser.organizationId,
        {
          id: user.id,
          email: user.email,
          displayName: user.displayName,
        },
        'Your account password was updated.',
      );

      return { message: 'Password reset successfully' };
    }

    throw new UnauthorizedException({
      code: 'UNAUTHORIZED',
      message: 'Password reset token or active session is required',
    });
  }

  async changePassword(
    dto: ChangePasswordDto,
    callerUser: AuthenticatedUser,
  ): Promise<{ message: string }> {
    const user = await this.prisma.user.findFirst({
      where: {
        id: callerUser.userId,
        organizationId: callerUser.organizationId,
      },
    });

    if (!user || user.accountStatus !== 'active' || !user.passwordHash) {
      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'User not found in organization',
      });
    }

    let passwordMatches = false;
    try {
      passwordMatches = await argon2.verify(user.passwordHash, dto.currentPassword);
    } catch {
      passwordMatches = false;
    }

    if (!passwordMatches) {
      throw new BadRequestException({
        code: 'INVALID_CREDENTIALS',
        message: 'Current password is incorrect',
      });
    }

    if (dto.currentPassword === dto.newPassword) {
      throw new BadRequestException({
        code: 'BAD_REQUEST',
        message: 'New password cannot be the same as your current password',
      });
    }

    this.validatePasswordIdentityRules(dto.newPassword, user);

    const passwordHash = await argon2.hash(dto.newPassword, {
      type: argon2.argon2id,
    });

    await this.prisma.$transaction(async (tx) => {
      // 1. Update user credentials & clear lockout
      await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash,
          failedLoginCount: 0,
          lockedUntil: null,
          accountStatus: 'active',
        },
      });

      // 2. Revoke other sessions (if any), preserving current session
      const isSessionUuid =
        callerUser.sessionId &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          callerUser.sessionId,
        );

      await tx.userSession.updateMany({
        where: {
          organizationId: callerUser.organizationId,
          userId: user.id,
          ...(isSessionUuid ? { id: { not: callerUser.sessionId } } : {}),
          revokedAt: null,
        },
        data: {
          revokedAt: new Date(),
          revokedReason: 'password_reset',
        },
      });
    });

    await this.notifyPasswordChanged(
      callerUser.organizationId,
      {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
      },
      'Password changed from account security settings.',
    );

    return { message: 'Password changed successfully' };
  }

  private async notifyPasswordChanged(
    organizationId: string,
    user: { id: string; email?: string | null; displayName?: string | null },
    detailMessage: string,
  ): Promise<void> {
    await NotificationsService.emitNotifications(this.prisma, {
      organizationId,
      events: [
        {
          userId: user.id,
          type: 'auth.password_changed',
          title: 'Password updated',
          body: detailMessage,
          payload: { href: '/account/profile' },
          dedupeKey: `auth.password_changed:${user.id}:${Date.now()}`,
        },
      ],
    });

    const { email } = user;
    if (email && typeof this.mailService?.sendSecurityAlertEmail === 'function') {
      await runInBackground('Security alert email', () =>
        this.mailService.sendSecurityAlertEmail({
          to: email,
          recipientName: user.displayName,
          subject: 'BisTech EMS Security Alert: Password Updated',
          heading: 'Your Password Was Changed',
          summary: detailMessage,
          detail: 'Other active sessions were automatically signed out for security.',
        }),
      );
    }
  }

  private buildAccountLockedMessage(lockedUntil: Date, now = new Date()): string {
    const remainingMs = Math.max(0, lockedUntil.getTime() - now.getTime());
    const remainingMinutes = Math.max(1, Math.ceil(remainingMs / 60_000));
    return `Account temporarily locked due to multiple failed login attempts. Please try again in ${remainingMinutes} minute${remainingMinutes === 1 ? '' : 's'}.`;
  }

  private validatePasswordStrength(password: string) {
    if (password.length < 8 || password.length > 128) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Password must be at least 8 characters (up to 128 characters)',
      });
    }
  }

  private validatePasswordIdentityRules(
    newPassword: string,
    user: { username?: string | null; name?: string | null; email?: string | null },
  ) {
    const lowerPwd = newPassword.toLowerCase();
    const tokens = [user.username, user.name, user.email?.split('@')[0]]
      .filter((t): t is string => Boolean(t && t.trim().length >= 3))
      .flatMap((t) => [t.trim().toLowerCase(), ...t.trim().toLowerCase().split(/\s+/)])
      .filter((t) => t.length >= 3);

    if (tokens.some((token) => lowerPwd.includes(token))) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Password cannot contain your name, username, or email',
      });
    }
  }

  async resolveAccessContext(
    userId: string,
    organizationId: string,
  ): Promise<{ roles: string[]; permissions: Record<string, string> } | null> {
    if (!this.prisma.user?.findUnique) {
      return null;
    }

    const user = await this.prisma.user.findUnique({
      where: {
        organizationId_id: {
          organizationId,
          id: userId,
        },
      },
      select: {
        id: true,
        accountStatus: true,
        userRoles: { select: ROLE_WITH_GRANTS_SELECT },
      },
    });

    if (!user || user.accountStatus !== 'active') {
      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'User session invalid',
      });
    }

    return resolveRolesAndPermissions(user.userRoles);
  }
}
