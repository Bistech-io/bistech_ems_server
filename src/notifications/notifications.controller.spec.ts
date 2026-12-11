import { BadRequestException } from '@nestjs/common';
import type { Request } from 'express';
import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import { NotificationsController } from './notifications.controller.js';
import type { NotificationsService } from './notifications.service.js';

const USER: AuthenticatedUser = {
  userId: '00000000-0000-4000-8000-000000000010',
  organizationId: '00000000-0000-4000-8000-000000000001',
  roles: ['employee'],
  permissions: {},
  sessionId: 'sess-1',
};

const VALID_ID = '00000000-0000-4000-8000-000000000100';

describe('NotificationsController', () => {
  it('validates query parameters and returns paginated envelope', async () => {
    const listNotifications = vi.fn().mockResolvedValue({
      items: [],
      meta: { page: 2, limit: 10, total: 0, totalPages: 1, unreadCount: 0 },
    });
    const controller = new NotificationsController({
      listNotifications,
    } as unknown as NotificationsService);

    const res = await controller.listNotifications(
      { user: USER } as Request,
      { page: '2', limit: '10', unreadOnly: 'true' },
    );

    expect(listNotifications).toHaveBeenCalledWith(USER, {
      page: 2,
      limit: 10,
      unreadOnly: true,
    });
    expect(res.success).toBe(true);
    expect(res.meta).toMatchObject({ page: 2, limit: 10, unreadCount: 0 });
  });

  it('rejects invalid UUID on PATCH :id/read and invalid query on GET', async () => {
    const controller = new NotificationsController({} as NotificationsService);

    await expect(
      controller.listNotifications({ user: USER } as Request, { limit: '200' }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.markAsRead('not-a-uuid', { user: USER } as Request),
    ).rejects.toThrow(BadRequestException);
  });

  it('delegates unread-count (with optional workspaceVersion), markAsRead, and markAllAsRead cleanly', async () => {
    const getUnreadCount = vi
      .fn()
      .mockResolvedValueOnce({ unreadCount: 5 })
      .mockResolvedValueOnce({ unreadCount: 5, workspace: { version: 2 } });
    const service = {
      getUnreadCount,
      markAsRead: vi.fn().mockResolvedValue({
        id: VALID_ID,
        readAt: '2026-12-10T10:00:00.000Z',
      }),
      markAllAsRead: vi.fn().mockResolvedValue({ updatedCount: 5 }),
    } as unknown as NotificationsService;

    const controller = new NotificationsController(service);
    const req = { user: USER } as Request;

    const countRes = await controller.getUnreadCount(req);
    expect(countRes.data).toEqual({ unreadCount: 5 });

    const pingRes = await controller.getUnreadCount(req, { workspaceVersion: '1' });
    expect(getUnreadCount).toHaveBeenLastCalledWith(USER, 1);
    expect(pingRes.data).toEqual({ unreadCount: 5, workspace: { version: 2 } });

    const readRes = await controller.markAsRead(VALID_ID, req);
    expect(readRes.data).toMatchObject({ id: VALID_ID });

    const readAllRes = await controller.markAllAsRead(req);
    expect(readAllRes.data).toEqual({ updatedCount: 5 });
  });
});
