import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import type { MailService } from '../common/mail/mail.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import { NotificationsSchedulerService } from './notifications-scheduler.service.js';
import { NotificationsService } from './notifications.service.js';
import { OrganizationService } from '../organization/organization.service.js';
import { SubTasksService } from '../tasks/sub-tasks.service.js';
import type { TasksRepository } from '../tasks/tasks.repository.js';

const ORG_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000010';
const OTHER_USER_ID = '00000000-0000-4000-8000-000000000020';
const TASK_ID = '00000000-0000-4000-8000-000000000030';
const DEPT_ID = '00000000-0000-4000-8000-000000000040';

const ADMIN_CALLER: AuthenticatedUser = {
  userId: USER_ID,
  organizationId: ORG_ID,
  sessionId: 'sess-1',
  roles: ['super_admin'],
  permissions: {
    'task.manage': 'org',
    'org.settings.manage': 'org',
  },
};

describe('Phase 4 (P3) Notification Preferences, Sub-tasks, Org Settings, Holidays & Retention', () => {
  it('returns default preferences, updates preferences, and suppresses muted categories (never muting security)', async () => {
    const findUnique = vi.fn().mockResolvedValue(null);
    const upsert = vi.fn().mockResolvedValue({
      mutedCategories: ['subtasks', 'board'],
      emailEnabled: false,
      digestMode: 'daily',
    });

    const prisma = {
      notificationPreference: { findUnique, upsert },
    } as unknown as PrismaService;

    const service = new NotificationsService(prisma);
    const defaults = await service.getPreferences(ADMIN_CALLER);
    expect(defaults).toMatchObject({
      mutedCategories: [],
      emailEnabled: true,
      digestMode: 'immediate',
    });

    const updated = await service.updatePreferences(ADMIN_CALLER, {
      mutedCategories: ['subtasks', 'board'],
      emailEnabled: false,
      digestMode: 'daily',
    });
    expect(updated).toMatchObject({
      mutedCategories: ['subtasks', 'board'],
      emailEnabled: false,
      digestMode: 'daily',
    });

    const createMany = vi.fn().mockResolvedValue({ count: 1 });
    await NotificationsService.emitNotifications(
      {
        notification: { createMany },
        notificationPreference: {
          findMany: vi.fn().mockResolvedValue([
            { userId: OTHER_USER_ID, mutedCategories: ['subtasks', 'board'] },
          ]),
        },
      },
      {
        organizationId: ORG_ID,
        events: [
          {
            userId: OTHER_USER_ID,
            type: 'task.sub_task_added',
            title: 'Should be muted',
            dedupeKey: 'st-1',
          },
          {
            userId: OTHER_USER_ID,
            type: 'board.notice.pinned',
            title: 'Should also be muted',
            dedupeKey: 'bn-1',
          },
          {
            userId: OTHER_USER_ID,
            type: 'auth.password_changed',
            title: 'Security alert never muted',
            dedupeKey: 'sec-1',
          },
        ],
      },
    );

    expect(createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          userId: OTHER_USER_ID,
          type: 'auth.password_changed',
        }),
      ],
      skipDuplicates: true,
    });
  });

  it('emits task.sub_task_added and 100% task.sub_tasks_completed milestone notifications', async () => {
    const createMany = vi.fn().mockResolvedValue({ count: 1 });
    const subTaskCreate = vi.fn().mockResolvedValue({
      id: 'st-1',
      taskId: TASK_ID,
      title: 'Write unit tests',
      description: null,
      status: 'PENDING',
      completedAt: null,
      createdAt: new Date('2026-12-10T09:00:00Z'),
      updatedAt: new Date('2026-12-10T09:00:00Z'),
      creator: { id: USER_ID, displayName: 'Admin', email: 'admin@bistech.io' },
    });
    const subTaskUpdate = vi.fn().mockResolvedValue({
      id: 'st-1',
      taskId: TASK_ID,
      title: 'Write unit tests',
      description: null,
      status: 'COMPLETED',
      completedAt: new Date('2026-12-10T10:00:00Z'),
      createdAt: new Date('2026-12-10T09:00:00Z'),
      updatedAt: new Date('2026-12-10T10:00:00Z'),
      creator: { id: USER_ID, displayName: 'Admin', email: 'admin@bistech.io' },
    });

    const prisma = {
      task: {
        findUnique: vi.fn().mockResolvedValue({
          id: TASK_ID,
          title: 'Launch API',
          departmentId: DEPT_ID,
          createdBy: USER_ID,
          assignments: [{ employeeId: 'emp-2', employee: { userId: OTHER_USER_ID } }],
        }),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          subTask: {
            create: subTaskCreate,
            findFirst: vi.fn().mockResolvedValue({
              id: 'st-1',
              taskId: TASK_ID,
              status: 'PENDING',
              completedAt: null,
            }),
            update: subTaskUpdate,
            findMany: vi
              .fn()
              .mockResolvedValue([{ status: 'COMPLETED' }]),
          },
          auditLog: { create: vi.fn().mockResolvedValue({}) },
          notification: { createMany },
        }),
      ),
    } as unknown as PrismaService;

    const repo = {
      findCallerEmployeeContext: vi.fn().mockResolvedValue({
        employeeId: null,
        headedDepartmentIds: [],
      }),
    } as unknown as TasksRepository;

    const service = new SubTasksService(prisma, repo);
    await service.createSubTask(TASK_ID, { title: 'Write unit tests', status: 'PENDING' }, ADMIN_CALLER);

    expect(createMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        data: [
          expect.objectContaining({
            userId: OTHER_USER_ID,
            type: 'task.sub_task_added',
          }),
        ],
      }),
    );

    await service.updateSubTask(TASK_ID, 'st-1', { status: 'COMPLETED' }, ADMIN_CALLER);

    expect(createMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: [
          expect.objectContaining({
            userId: OTHER_USER_ID,
            type: 'task.sub_tasks_completed',
          }),
        ],
      }),
    );
  });

  it('announces organization schedule updates to active users via organization.settings_updated', async () => {
    const createMany = vi.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      organization: {
        findUnique: vi.fn().mockResolvedValue({
          id: ORG_ID,
          name: 'BisTech',
          slug: 'bistech',
          timezone: 'Asia/Dhaka',
          allowedOfficeIps: [],
          settings: {
            workStart: '10:00',
            graceMinutes: 15,
            workEnd: '18:30',
            weekendDays: [5, 6],
          },
        }),
        update: vi.fn().mockResolvedValue({
          name: 'BisTech',
          slug: 'bistech',
          timezone: 'Asia/Dhaka',
          allowedOfficeIps: [],
          settings: {
            workStart: '09:30',
            graceMinutes: 15,
            workEnd: '18:30',
            weekendDays: [5, 6],
          },
        }),
      },
      user: {
        findMany: vi.fn().mockResolvedValue([
          { id: USER_ID },
          { id: OTHER_USER_ID },
        ]),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      notification: { createMany },
    } as unknown as PrismaService;

    const service = new OrganizationService(prisma);
    await service.updateSettings(ORG_ID, { workStart: '09:30' }, ADMIN_CALLER);

    expect(createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          userId: OTHER_USER_ID,
          type: 'organization.settings_updated',
        }),
      ],
      skipDuplicates: true,
    });
  });

  it('dispatches holiday reminders, daily digests, and 90-day read pruning in scheduler', async () => {
    const createMany = vi.fn().mockResolvedValue({ count: 1 });
    const deleteMany = vi.fn().mockResolvedValue({ count: 7 });
    const sendDailyDigestEmail = vi.fn().mockResolvedValue(undefined);

    const prisma = {
      organization: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: ORG_ID,
            timezone: 'Asia/Dhaka',
            settings: {
              workStart: '10:00',
              graceMinutes: 15,
              workEnd: '18:30',
              weekendDays: [5, 6],
            },
          },
        ]),
      },
      task: { findMany: vi.fn().mockResolvedValue([]) },
      holiday: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'hol-1',
              name: 'Victory Day',
              holidayDate: new Date('2026-12-11T00:00:00Z'),
            },
          ])
          .mockResolvedValue([]),
      },
      user: {
        findMany: vi.fn().mockResolvedValue([{ id: OTHER_USER_ID }]),
      },
      attendanceRecord: { findMany: vi.fn().mockResolvedValue([]) },
      notificationPreference: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([
            {
              userId: OTHER_USER_ID,
              user: {
                email: 'emp@bistech.io',
                displayName: 'Mehedi',
                accountStatus: 'active',
              },
            },
          ]),
      },
      notification: {
        createMany,
        findMany: vi.fn().mockResolvedValue([
          {
            title: 'Upcoming holiday tomorrow: Victory Day',
            body: 'No check-in needed',
            createdAt: new Date('2026-12-10T10:00:00Z'),
          },
        ]),
        deleteMany,
      },
    } as unknown as PrismaService;

    const scheduler = new NotificationsSchedulerService(prisma, {
      sendDailyDigestEmail,
    } as unknown as MailService);

    const summary = await scheduler.dispatchScheduledReminders(new Date('2026-12-10T13:00:00Z'));

    expect(summary).toMatchObject({
      holidayUpcomingCount: 1,
      dailyDigestSentCount: 1,
      prunedReadCount: 7,
    });
    expect(createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          userId: OTHER_USER_ID,
          type: 'organization.holiday_upcoming',
        }),
      ],
      skipDuplicates: true,
    });
    expect(sendDailyDigestEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'emp@bistech.io',
        unreadCount: 1,
      }),
    );
    expect(deleteMany).toHaveBeenCalled();
  });
});
