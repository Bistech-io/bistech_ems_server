import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import { PrismaService } from '../database/prisma.service.js';
import type { ListNotificationsQueryDto } from './dto/notifications.dto.js';

export interface NotificationEventInput {
  userId: string;
  type: string;
  title: string;
  body?: string | null;
  payload?: Record<string, unknown>;
  dedupeKey: string;
  upsert?: boolean;
}

export interface NotificationDelegateLike {
  create?: (args: { data: Prisma.NotificationUncheckedCreateInput }) => Promise<unknown>;
  createMany?: (args: {
    data: Prisma.NotificationCreateManyInput[];
    skipDuplicates?: boolean;
  }) => Promise<unknown>;
  upsert?: (args: {
    where: { userId_dedupeKey: { userId: string; dedupeKey: string } };
    update: Prisma.NotificationUncheckedUpdateInput;
    create: Prisma.NotificationUncheckedCreateInput;
  }) => Promise<unknown>;
}

export interface NotificationDbLike {
  notification?: object;
}

export interface NotificationItemDto {
  id: string;
  type: string;
  title: string;
  body: string | null;
  payload: Record<string, unknown>;
  readAt: string | null;
  createdAt: string;
}

export function normalizeNotificationPayload(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

@Injectable()
export class NotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Emits notifications safely inside either a Prisma transaction client or the root PrismaService.
   * Deduplicates within the batch and tolerates partial unit-test transaction mocks.
   */
  static async emitNotifications(
    db: NotificationDbLike,
    params: {
      organizationId: string;
      events: NotificationEventInput[];
      excludeUserId?: string;
      now?: Date;
    },
  ): Promise<void> {
    const delegate = db.notification as NotificationDelegateLike | undefined;
    if (!delegate) return;

    const deduped = new Map<string, NotificationEventInput>();
    for (const event of params.events) {
      if (!event.userId || (params.excludeUserId && event.userId === params.excludeUserId)) {
        continue;
      }
      deduped.set(`${event.userId}:${event.dedupeKey}`, event);
    }

    if (deduped.size === 0) return;

    const now = params.now ?? new Date();
    const upsertEvents: NotificationEventInput[] = [];
    const insertEvents: NotificationEventInput[] = [];

    for (const event of deduped.values()) {
      if (event.upsert && typeof delegate.upsert === 'function') {
        upsertEvents.push(event);
      } else {
        insertEvents.push(event);
      }
    }

    for (const event of upsertEvents) {
      const payload = (event.payload ?? {}) as Prisma.InputJsonValue;
      await delegate.upsert!({
        where: {
          userId_dedupeKey: {
            userId: event.userId,
            dedupeKey: event.dedupeKey,
          },
        },
        update: {
          type: event.type,
          title: event.title,
          body: event.body ?? null,
          payload,
          readAt: null,
          createdAt: now,
        },
        create: {
          organizationId: params.organizationId,
          userId: event.userId,
          type: event.type,
          title: event.title,
          body: event.body ?? null,
          payload,
          dedupeKey: event.dedupeKey,
        },
      });
    }

    if (insertEvents.length === 0) return;

    const rows = insertEvents.map((event) => ({
      organizationId: params.organizationId,
      userId: event.userId,
      type: event.type,
      title: event.title,
      body: event.body ?? null,
      payload: (event.payload ?? {}) as Prisma.InputJsonValue,
      dedupeKey: event.dedupeKey,
    }));

    if (typeof delegate.createMany === 'function') {
      await delegate.createMany({
        data: rows,
        skipDuplicates: true,
      });
      return;
    }

    if (typeof delegate.create === 'function') {
      for (const row of rows) {
        await delegate.create({ data: row });
      }
    }
  }

  async emit(
    db: NotificationDbLike,
    params: {
      organizationId: string;
      events: NotificationEventInput[];
      excludeUserId?: string;
      now?: Date;
    },
  ): Promise<void> {
    return NotificationsService.emitNotifications(db, params);
  }

  async listNotifications(caller: AuthenticatedUser, query: ListNotificationsQueryDto) {
    const { organizationId, userId } = caller;
    const where: Prisma.NotificationWhereInput = {
      organizationId,
      userId,
      ...(query.unreadOnly ? { readAt: null } : {}),
      ...(query.type ? { type: query.type } : {}),
    };

    const skip = (query.page - 1) * query.limit;

    const [rows, total, unreadCount] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take: query.limit,
        select: {
          id: true,
          type: true,
          title: true,
          body: true,
          payload: true,
          readAt: true,
          createdAt: true,
        },
      }),
      this.prisma.notification.count({ where }),
      this.prisma.notification.count({
        where: {
          organizationId,
          userId,
          readAt: null,
        },
      }),
    ]);

    const items: NotificationItemDto[] = rows.map((row) => ({
      id: row.id,
      type: row.type,
      title: row.title,
      body: row.body,
      payload: normalizeNotificationPayload(row.payload),
      readAt: row.readAt ? row.readAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    }));

    return {
      items,
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.limit)),
        unreadCount,
      },
    };
  }

  async getUnreadCount(caller: AuthenticatedUser) {
    const unreadCount = await this.prisma.notification.count({
      where: {
        organizationId: caller.organizationId,
        userId: caller.userId,
        readAt: null,
      },
    });

    return { unreadCount };
  }

  async markAsRead(id: string, caller: AuthenticatedUser) {
    const { organizationId, userId } = caller;
    const existing = await this.prisma.notification.findFirst({
      where: {
        id,
        organizationId,
        userId,
      },
      select: {
        id: true,
        readAt: true,
      },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Notification not found',
      });
    }

    if (existing.readAt) {
      return {
        id: existing.id,
        readAt: existing.readAt.toISOString(),
      };
    }

    const now = new Date();
    const updated = await this.prisma.notification.update({
      where: { id: existing.id },
      data: { readAt: now },
      select: { id: true, readAt: true },
    });

    return {
      id: updated.id,
      readAt: (updated.readAt ?? now).toISOString(),
    };
  }

  async markAllAsRead(caller: AuthenticatedUser) {
    const result = await this.prisma.notification.updateMany({
      where: {
        organizationId: caller.organizationId,
        userId: caller.userId,
        readAt: null,
      },
      data: {
        readAt: new Date(),
      },
    });

    return {
      updatedCount: result.count,
    };
  }
}
