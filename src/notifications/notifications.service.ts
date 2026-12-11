import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import { PrismaService } from '../database/prisma.service.js';
import { RemoteWorkspaceService } from '../remote-workspace/remote-workspace.service.js';
import {
  NOTIFICATION_MUTEABLE_CATEGORIES,
  type ListNotificationsQueryDto,
  type NotificationDigestMode,
  type NotificationFilterCategory,
  type NotificationMuteableCategory,
  type UpdateNotificationPreferencesDto,
} from './dto/notifications.dto.js';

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

export interface NotificationPreferenceDelegateLike {
  findMany?: (args: {
    where: Record<string, unknown>;
    select: Record<string, unknown>;
  }) => Promise<Array<{ userId: string; mutedCategories: string[] }>>;
}

export interface NotificationDbLike {
  notification?: object;
  notificationPreference?: object;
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

export interface NotificationPreferencesDto {
  mutedCategories: NotificationMuteableCategory[];
  emailEnabled: boolean;
  digestMode: NotificationDigestMode;
  availableCategories: readonly NotificationMuteableCategory[];
}

export function normalizeNotificationPayload(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

export function resolveNotificationCategory(type: string): NotificationFilterCategory {
  if (type.startsWith('task.sub_task')) return 'subtasks';
  if (type.startsWith('task.')) return 'tasks';
  if (type.startsWith('team.')) return 'teams';
  if (type.startsWith('board.') || type.startsWith('feedback.')) return 'board';
  if (type.startsWith('attendance.')) return 'attendance';
  if (type.startsWith('organization.')) return 'organization';
  if (type.startsWith('rbac.') || type.startsWith('department.')) return 'governance';
  return 'security';
}

function buildCategoryWhereFilter(
  category: NotificationFilterCategory,
): Prisma.NotificationWhereInput {
  switch (category) {
    case 'subtasks':
      return { type: { startsWith: 'task.sub_task' } };
    case 'tasks':
      return {
        AND: [
          { type: { startsWith: 'task.' } },
          { NOT: { type: { startsWith: 'task.sub_task' } } },
        ],
      };
    case 'teams':
      return { type: { startsWith: 'team.' } };
    case 'board':
      return {
        OR: [{ type: { startsWith: 'board.' } }, { type: { startsWith: 'feedback.' } }],
      };
    case 'attendance':
      return { type: { startsWith: 'attendance.' } };
    case 'organization':
      return { type: { startsWith: 'organization.' } };
    case 'governance':
      return {
        OR: [{ type: { startsWith: 'rbac.' } }, { type: { startsWith: 'department.' } }],
      };
    case 'security':
      return {
        OR: [
          { type: { startsWith: 'auth.' } },
          { type: { startsWith: 'user.' } },
          { type: { startsWith: 'employee.' } },
        ],
      };
  }
}

function isMissingPreferencesTableError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const record = err as { code?: unknown; message?: unknown };
  if (record.code === 'P2021') return true;
  return (
    typeof record.message === 'string' &&
    record.message.includes('notification_preferences')
  );
}

const DEFAULT_MUTED_CATEGORIES: NotificationMuteableCategory[] = [];

@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly remoteWorkspaceService?: RemoteWorkspaceService,
  ) {}

  private async ensurePreferencesTable(): Promise<boolean> {
    if (typeof this.prisma.$executeRawUnsafe !== 'function') return false;
    try {
      await this.prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "notification_preferences" (
          "id" UUID NOT NULL DEFAULT gen_random_uuid(),
          "organization_id" UUID NOT NULL,
          "user_id" UUID NOT NULL,
          "muted_categories" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
          "email_enabled" BOOLEAN NOT NULL DEFAULT true,
          "digest_mode" TEXT NOT NULL DEFAULT 'immediate',
          "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("id")
        );
        CREATE UNIQUE INDEX IF NOT EXISTS "notification_preferences_user_id_key" ON "notification_preferences"("user_id");
        CREATE UNIQUE INDEX IF NOT EXISTS "notification_preferences_organization_id_user_id_key" ON "notification_preferences"("organization_id", "user_id");
        CREATE INDEX IF NOT EXISTS "notification_preferences_organization_id_digest_mode_idx" ON "notification_preferences"("organization_id", "digest_mode");
      `);
      return true;
    } catch {
      return false;
    }
  }

  private normalizeMutedCategories(raw: unknown): NotificationMuteableCategory[] {
    if (!Array.isArray(raw)) return [...DEFAULT_MUTED_CATEGORIES];
    const allowed = new Set<string>(NOTIFICATION_MUTEABLE_CATEGORIES);
    return Array.from(
      new Set(
        raw.filter((item): item is NotificationMuteableCategory =>
          typeof item === 'string' && allowed.has(item),
        ),
      ),
    );
  }

  private normalizeDigestMode(raw: unknown): NotificationDigestMode {
    if (raw === 'daily' || raw === 'off' || raw === 'immediate') return raw;
    return 'immediate';
  }

  /**
   * Emits notifications safely inside either a Prisma transaction client or the root PrismaService.
   * Deduplicates within the batch, respects user muted categories, and tolerates partial unit-test mocks.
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

    // Respect per-user muted categories when preferences delegate is available
    const prefDelegate = db.notificationPreference as
      | NotificationPreferenceDelegateLike
      | undefined;
    const mutedByUser = new Map<string, Set<string>>();
    if (prefDelegate && typeof prefDelegate.findMany === 'function') {
      try {
        const userIds = Array.from(new Set(Array.from(deduped.values()).map((e) => e.userId)));
        const prefs = await prefDelegate.findMany({
          where: {
            organizationId: params.organizationId,
            userId: { in: userIds },
          },
          select: { userId: true, mutedCategories: true },
        });
        for (const pref of prefs) {
          mutedByUser.set(pref.userId, new Set(pref.mutedCategories ?? []));
        }
      } catch {
        // Ignore preference lookup errors (e.g., pending migration or minimal mocks).
      }
    }

    const filteredEvents = Array.from(deduped.values()).filter((event) => {
      const muted = mutedByUser.get(event.userId);
      if (!muted || muted.size === 0) return true;
      const category = resolveNotificationCategory(event.type);
      if (category === 'security' || category === 'governance') return true;
      return !muted.has(category);
    });

    if (filteredEvents.length === 0) return;

    const now = params.now ?? new Date();
    const upsertEvents: NotificationEventInput[] = [];
    const insertEvents: NotificationEventInput[] = [];

    for (const event of filteredEvents) {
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
    const categoryWhere = query.category ? buildCategoryWhereFilter(query.category) : undefined;
    const where: Prisma.NotificationWhereInput = {
      organizationId,
      userId,
      ...(query.unreadOnly ? { readAt: null } : {}),
      ...(query.type ? { type: query.type } : {}),
      ...(categoryWhere ? categoryWhere : {}),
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

  async getUnreadCount(caller: AuthenticatedUser, workspaceVersion?: number) {
    const unreadCount = await this.prisma.notification.count({
      where: {
        organizationId: caller.organizationId,
        userId: caller.userId,
        readAt: null,
      },
    });

    if (workspaceVersion === undefined || !this.remoteWorkspaceService) {
      return { unreadCount };
    }

    const workspace = await this.remoteWorkspaceService.getPingSnapshotIfChanged(
      caller.organizationId,
      workspaceVersion,
    );

    if (!workspace) {
      return { unreadCount };
    }

    return { unreadCount, workspace };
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

  async getPreferences(caller: AuthenticatedUser): Promise<NotificationPreferencesDto> {
    const defaults: NotificationPreferencesDto = {
      mutedCategories: [],
      emailEnabled: true,
      digestMode: 'immediate',
      availableCategories: NOTIFICATION_MUTEABLE_CATEGORIES,
    };

    try {
      const row = await this.prisma.notificationPreference.findUnique({
        where: { userId: caller.userId },
        select: {
          mutedCategories: true,
          emailEnabled: true,
          digestMode: true,
        },
      });
      if (!row) return defaults;
      return {
        mutedCategories: this.normalizeMutedCategories(row.mutedCategories),
        emailEnabled: row.emailEnabled,
        digestMode: this.normalizeDigestMode(row.digestMode),
        availableCategories: NOTIFICATION_MUTEABLE_CATEGORIES,
      };
    } catch (err) {
      if (!isMissingPreferencesTableError(err)) throw err;
      await this.ensurePreferencesTable();
      return defaults;
    }
  }

  async updatePreferences(
    caller: AuthenticatedUser,
    dto: UpdateNotificationPreferencesDto,
  ): Promise<NotificationPreferencesDto> {
    const persist = async () =>
      this.prisma.notificationPreference.upsert({
        where: { userId: caller.userId },
        update: {
          ...(dto.mutedCategories !== undefined ? { mutedCategories: dto.mutedCategories } : {}),
          ...(dto.emailEnabled !== undefined ? { emailEnabled: dto.emailEnabled } : {}),
          ...(dto.digestMode !== undefined ? { digestMode: dto.digestMode } : {}),
        },
        create: {
          organizationId: caller.organizationId,
          userId: caller.userId,
          mutedCategories: dto.mutedCategories ?? [],
          emailEnabled: dto.emailEnabled ?? true,
          digestMode: dto.digestMode ?? 'immediate',
        },
        select: {
          mutedCategories: true,
          emailEnabled: true,
          digestMode: true,
        },
      });

    let updated: { mutedCategories: string[]; emailEnabled: boolean; digestMode: string };
    try {
      updated = await persist();
    } catch (err) {
      if (!isMissingPreferencesTableError(err)) throw err;
      const provisioned = await this.ensurePreferencesTable();
      if (!provisioned) {
        return {
          mutedCategories: dto.mutedCategories ?? [],
          emailEnabled: dto.emailEnabled ?? true,
          digestMode: dto.digestMode ?? 'immediate',
          availableCategories: NOTIFICATION_MUTEABLE_CATEGORIES,
        };
      }
      updated = await persist();
    }

    return {
      mutedCategories: this.normalizeMutedCategories(updated.mutedCategories),
      emailEnabled: updated.emailEnabled,
      digestMode: this.normalizeDigestMode(updated.digestMode),
      availableCategories: NOTIFICATION_MUTEABLE_CATEGORIES,
    };
  }
}
