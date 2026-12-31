import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import type { PrismaService } from '../database/prisma.service.js';
import { NotificationsService } from './notifications.service.js';

const ORG_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000010';
const OTHER_USER_ID = '00000000-0000-4000-8000-000000000020';
const NOTIF_ID = '00000000-0000-4000-8000-000000000100';

const CALLER: AuthenticatedUser = {
  userId: USER_ID,
  organizationId: ORG_ID,
  roles: ['employee'],
  permissions: {},
  sessionId: 'sess-1',
};

describe('NotificationsService', () => {
  it('lists paginated notifications scoped to caller org and user with unreadCount', async () => {
    const findMany = vi.fn().mockResolvedValue([
      {
        id: NOTIF_ID,
        type: 'task.assigned',
        title: 'New task assigned: Q4 Audit',
        body: 'Priority: high',
        payload: { taskId: 'task-1' },
        readAt: null,
        createdAt: new Date('2026-12-10T08:00:00Z'),
      },
    ]);
    const count = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(1);

    const prisma = {
      notification: { findMany, count },
    } as unknown as PrismaService;

    const service = new NotificationsService(prisma);
    const result = await service.listNotifications(CALLER, {
      page: 1,
      limit: 20,
      unreadOnly: true,
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          organizationId: ORG_ID,
          userId: USER_ID,
          readAt: null,
        },
        skip: 0,
        take: 20,
      }),
    );
    expect(result).toEqual({
      items: [
        {
          id: NOTIF_ID,
          type: 'task.assigned',
          title: 'New task assigned: Q4 Audit',
          body: 'Priority: high',
          payload: { taskId: 'task-1' },
          readAt: null,
          createdAt: '2026-12-10T08:00:00.000Z',
        },
      ],
      meta: {
        page: 1,
        limit: 20,
        total: 1,
        totalPages: 1,
        unreadCount: 1,
      },
    });
  });

  it('returns unread notification count for caller', async () => {
    const count = vi.fn().mockResolvedValue(4);
    const prisma = { notification: { count } } as unknown as PrismaService;
    const service = new NotificationsService(prisma);

    const result = await service.getUnreadCount(CALLER);

    expect(count).toHaveBeenCalledWith({
      where: { organizationId: ORG_ID, userId: USER_ID, readAt: null },
    });
    expect(result).toEqual({ unreadCount: 4 });
  });

  it('marks unread notification as read and stays idempotent when already read', async () => {
    const findFirst = vi
      .fn()
      .mockResolvedValueOnce({ id: NOTIF_ID, readAt: null })
      .mockResolvedValueOnce({
        id: NOTIF_ID,
        readAt: new Date('2026-12-10T09:00:00Z'),
      });
    const update = vi.fn().mockResolvedValue({
      id: NOTIF_ID,
      readAt: new Date('2026-12-10T09:00:00Z'),
    });

    const prisma = {
      notification: { findFirst, update },
    } as unknown as PrismaService;

    const service = new NotificationsService(prisma);

    const first = await service.markAsRead(NOTIF_ID, CALLER);
    expect(update).toHaveBeenCalledTimes(1);
    expect(first).toEqual({
      id: NOTIF_ID,
      readAt: '2026-12-10T09:00:00.000Z',
    });

    const second = await service.markAsRead(NOTIF_ID, CALLER);
    expect(update).toHaveBeenCalledTimes(1);
    expect(second.readAt).toBe('2026-12-10T09:00:00.000Z');
  });

  it('throws NotFoundException when notification does not belong to caller', async () => {
    const prisma = {
      notification: { findFirst: vi.fn().mockResolvedValue(null) },
    } as unknown as PrismaService;
    const service = new NotificationsService(prisma);

    await expect(service.markAsRead(NOTIF_ID, CALLER)).rejects.toThrow(NotFoundException);
  });

  it('marks all unread notifications as read', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 3 });
    const prisma = { notification: { updateMany } } as unknown as PrismaService;
    const service = new NotificationsService(prisma);

    const result = await service.markAllAsRead(CALLER);

    expect(updateMany).toHaveBeenCalledWith({
      where: { organizationId: ORG_ID, userId: USER_ID, readAt: null },
      data: { readAt: expect.any(Date) },
    });
    expect(result).toEqual({ updatedCount: 3 });
  });

  it('emitNotifications deduplicates, excludes actor, and supports upsert + createMany', async () => {
    const upsert = vi.fn().mockResolvedValue({});
    const createMany = vi.fn().mockResolvedValue({ count: 1 });

    await NotificationsService.emitNotifications(
      { notification: { upsert, createMany } },
      {
        organizationId: ORG_ID,
        excludeUserId: USER_ID,
        events: [
          {
            userId: USER_ID,
            type: 'task.assigned',
            title: 'Self notification skipped',
            dedupeKey: 'skip-me',
          },
          {
            userId: OTHER_USER_ID,
            type: 'task.assigned',
            title: 'Upsert event',
            dedupeKey: 'task.assigned:1',
            upsert: true,
          },
          {
            userId: OTHER_USER_ID,
            type: 'task.cancelled',
            title: 'Insert event',
            dedupeKey: 'task.cancelled:1',
          },
          {
            userId: OTHER_USER_ID,
            type: 'task.cancelled',
            title: 'Duplicate insert event',
            dedupeKey: 'task.cancelled:1',
          },
        ],
      },
    );

    expect(upsert).toHaveBeenCalledTimes(1);
    expect(createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          organizationId: ORG_ID,
          userId: OTHER_USER_ID,
          type: 'task.cancelled',
          dedupeKey: 'task.cancelled:1',
        }),
      ],
      skipDuplicates: true,
    });
  });

  it('getUnreadCount piggybacks workspace snapshot only when workspaceVersion differs', async () => {
    const prisma = {
      notification: { count: vi.fn().mockResolvedValue(2) },
    } as unknown as PrismaService;
    const getPingSnapshotIfChanged = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ version: 4, desks: [], zones: [] });
    const service = new NotificationsService(prisma, {
      getPingSnapshotIfChanged,
    } as never);

    expect(await service.getUnreadCount(CALLER)).toEqual({ unreadCount: 2 });
    expect(getPingSnapshotIfChanged).not.toHaveBeenCalled();

    expect(await service.getUnreadCount(CALLER, 4)).toEqual({ unreadCount: 2 });
    expect(await service.getUnreadCount(CALLER, 3)).toEqual({
      unreadCount: 2,
      workspace: { version: 4, desks: [], zones: [] },
    });
  });
});
