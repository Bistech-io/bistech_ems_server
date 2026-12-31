import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthService } from '../auth/auth.service.js';
import { NotificationsCronController } from './notifications-cron.controller.js';
import type { NotificationsSchedulerService } from './notifications-scheduler.service.js';

describe('NotificationsCronController', () => {
  const prevSecret = process.env.CRON_SECRET;

  afterEach(() => {
    process.env.CRON_SECRET = prevSecret;
    vi.restoreAllMocks();
  });

  it('rejects unauthenticated callers without valid CRON_SECRET', async () => {
    process.env.CRON_SECRET = 'top-secret-cron';
    const controller = new NotificationsCronController(
      {} as NotificationsSchedulerService,
      {} as AuthService,
    );

    await expect(
      controller.dispatchGet({ headers: {}, cookies: {} } as unknown as Request),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('allows bearer CRON_SECRET to trigger scheduled reminder dispatch', async () => {
    process.env.CRON_SECRET = 'top-secret-cron';
    const dispatchScheduledReminders = vi.fn().mockResolvedValue({
      organizationsProcessed: 1,
      taskDueSoonCount: 2,
      taskOverdueCount: 1,
      missedCheckOutCount: 1,
      executedAt: '2026-12-10T13:00:00.000Z',
    });

    const controller = new NotificationsCronController(
      { dispatchScheduledReminders } as unknown as NotificationsSchedulerService,
      {} as AuthService,
    );

    const res = await controller.dispatchGet({
      headers: { authorization: 'Bearer top-secret-cron' },
      cookies: {},
    } as unknown as Request);

    expect(dispatchScheduledReminders).toHaveBeenCalledTimes(1);
    expect(res.data).toMatchObject({
      taskDueSoonCount: 2,
      taskOverdueCount: 1,
      missedCheckOutCount: 1,
    });
  });

  it('rejects non-super_admin cookie user with ForbiddenException', async () => {
    delete process.env.CRON_SECRET;
    const authService = {
      verifyAccessToken: vi.fn().mockResolvedValue({
        sub: 'user-1',
        orgId: 'org-1',
        sessionId: 'sess-1',
        roles: ['employee'],
      }),
      resolveAccessContext: vi.fn().mockResolvedValue({
        roles: ['employee'],
        permissions: {},
      }),
    } as unknown as AuthService;

    const controller = new NotificationsCronController(
      {} as NotificationsSchedulerService,
      authService,
    );

    await expect(
      controller.dispatchPost({
        headers: {},
        cookies: { ems_access: 'jwt-token' },
      } as unknown as Request),
    ).rejects.toThrow(ForbiddenException);
  });
});
