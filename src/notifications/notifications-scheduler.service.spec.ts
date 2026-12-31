import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { NotificationsSchedulerService } from './notifications-scheduler.service.js';

const ORG_ID = '00000000-0000-4000-8000-000000000001';

describe('NotificationsSchedulerService', () => {
  it('dispatches task.due_soon, task.overdue (assignee + creator), and attendance.missed_checkout after workEnd', async () => {
    const createMany = vi.fn().mockResolvedValue({ count: 4 });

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
      task: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'task-due-soon',
            title: 'Sprint Demo Deck',
            dueDate: new Date('2026-12-11T00:00:00Z'), // tomorrow relative to Dec 10
            createdBy: 'creator-1',
            assignments: [
              {
                id: 'asg-soon',
                employee: { userId: 'emp-user-1', employmentStatus: 'active' },
              },
            ],
          },
          {
            id: 'task-overdue',
            title: 'Q4 Compliance Check',
            dueDate: new Date('2026-12-08T00:00:00Z'), // overdue
            createdBy: 'creator-1',
            assignments: [
              {
                id: 'asg-late',
                employee: { userId: 'emp-user-2', employmentStatus: 'active' },
              },
            ],
          },
        ]),
      },
      holiday: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      attendanceRecord: {
        findMany: vi.fn().mockResolvedValue([
          {
            employeeId: 'emp-id-3',
            employee: { userId: 'emp-user-3' },
          },
        ]),
      },
      notification: {
        createMany,
      },
    } as unknown as PrismaService;

    const scheduler = new NotificationsSchedulerService(prisma);
    // 2026-12-10T13:00:00Z = 19:00 Asia/Dhaka (Thursday working day, past 18:30 workEnd)
    const summary = await scheduler.dispatchScheduledReminders(new Date('2026-12-10T13:00:00Z'));

    expect(summary).toMatchObject({
      organizationsProcessed: 1,
      taskDueSoonCount: 1,
      taskOverdueCount: 1,
      missedCheckOutCount: 1,
    });

    expect(createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({
          userId: 'emp-user-1',
          type: 'task.due_soon',
          dedupeKey: 'task.due_soon:asg-soon:2026-12-11',
        }),
        expect.objectContaining({
          userId: 'emp-user-2',
          type: 'task.overdue',
          dedupeKey: 'task.overdue:asg-late:2026-12-10',
        }),
        expect.objectContaining({
          userId: 'creator-1',
          type: 'task.overdue',
          dedupeKey: 'task.overdue_owner:task-overdue:2026-12-10',
        }),
        expect.objectContaining({
          userId: 'emp-user-3',
          type: 'attendance.missed_checkout',
          dedupeKey: 'attendance.missed_checkout:emp-id-3:2026-12-10',
        }),
      ]),
      skipDuplicates: true,
    });
  });

  it('skips missed check-out reminders on weekends or before shift workEnd', async () => {
    const findAttendance = vi.fn();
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
      task: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      holiday: { findMany: vi.fn().mockResolvedValue([]) },
      attendanceRecord: { findMany: findAttendance },
      notification: { createMany: vi.fn() },
    } as unknown as PrismaService;

    const scheduler = new NotificationsSchedulerService(prisma);
    // 2026-12-10T06:00:00Z = 12:00 Asia/Dhaka (before 18:30 workEnd)
    const summary = await scheduler.dispatchScheduledReminders(new Date('2026-12-10T06:00:00Z'));

    expect(findAttendance).not.toHaveBeenCalled();
    expect(summary.missedCheckOutCount).toBe(0);
  });
});
