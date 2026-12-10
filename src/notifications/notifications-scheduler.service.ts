import { Injectable } from '@nestjs/common';
import {
  getOrgZonedParts,
  isOrgWorkingDate,
  normalizeOrgSettings,
  toIsoDateString,
} from '../attendance/absence.query.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  NotificationsService,
  type NotificationEventInput,
} from './notifications.service.js';

export interface ReminderDispatchSummary {
  organizationsProcessed: number;
  taskDueSoonCount: number;
  taskOverdueCount: number;
  missedCheckOutCount: number;
  executedAt: string;
}

function addDaysIso(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function parseHhMmToMinutes(hhmm: string): number {
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr);
  const m = Number(mStr ?? 0);
  if (Number.isNaN(h) || Number.isNaN(m)) return 18 * 60 + 30;
  return h * 60 + m;
}

@Injectable()
export class NotificationsSchedulerService {
  constructor(private readonly prisma: PrismaService) {}

  async dispatchScheduledReminders(now: Date = new Date()): Promise<ReminderDispatchSummary> {
    const organizations = await this.prisma.organization.findMany({
      select: {
        id: true,
        timezone: true,
        settings: true,
      },
    });

    let taskDueSoonCount = 0;
    let taskOverdueCount = 0;
    let missedCheckOutCount = 0;

    for (const org of organizations) {
      const settings = normalizeOrgSettings(org.settings);
      const { dateStr: todayDateStr, minutesSinceMidnight } = getOrgZonedParts(
        now,
        org.timezone,
      );
      const tomorrowDateStr = addDaysIso(todayDateStr, 1);
      const events: NotificationEventInput[] = [];

      // 1. Task Due Soon (today or tomorrow) & Overdue reminders
      const activeTasks = await this.prisma.task.findMany({
        where: {
          organizationId: org.id,
          status: 'active',
          dueDate: { not: null },
        },
        select: {
          id: true,
          title: true,
          dueDate: true,
          createdBy: true,
          assignments: {
            where: {
              status: { in: ['todo', 'in_progress', 'changes_requested'] },
            },
            select: {
              id: true,
              employee: {
                select: {
                  userId: true,
                  employmentStatus: true,
                },
              },
            },
          },
        },
      });

      for (const task of activeTasks) {
        if (!task.dueDate) continue;
        const dueDateStr = toIsoDateString(task.dueDate);
        const openAssignments = task.assignments.filter(
          (a) => a.employee.employmentStatus === 'active' && Boolean(a.employee.userId),
        );
        if (openAssignments.length === 0) continue;

        if (dueDateStr === todayDateStr || dueDateStr === tomorrowDateStr) {
          for (const assignment of openAssignments) {
            events.push({
              userId: assignment.employee.userId,
              type: 'task.due_soon',
              title:
                dueDateStr === todayDateStr
                  ? `Task due today: ${task.title}`
                  : `Task due tomorrow: ${task.title}`,
              body: `Deadline: ${dueDateStr}`,
              payload: {
                taskId: task.id,
                assignmentId: assignment.id,
                dueDate: dueDateStr,
                href: `/tasks?taskId=${task.id}`,
              },
              dedupeKey: `task.due_soon:${assignment.id}:${dueDateStr}`,
            });
            taskDueSoonCount += 1;
          }
        } else if (dueDateStr < todayDateStr) {
          for (const assignment of openAssignments) {
            events.push({
              userId: assignment.employee.userId,
              type: 'task.overdue',
              title: `Overdue task: ${task.title}`,
              body: `Was due on ${dueDateStr}`,
              payload: {
                taskId: task.id,
                assignmentId: assignment.id,
                dueDate: dueDateStr,
                href: `/tasks?taskId=${task.id}`,
              },
              dedupeKey: `task.overdue:${assignment.id}:${todayDateStr}`,
            });
            taskOverdueCount += 1;
          }

          const hasOtherAssignees = openAssignments.some(
            (a) => a.employee.userId !== task.createdBy,
          );
          if (hasOtherAssignees && task.createdBy) {
            events.push({
              userId: task.createdBy,
              type: 'task.overdue',
              title: `Assigned task overdue: ${task.title}`,
              body: `Due date ${dueDateStr} passed with open assignments`,
              payload: {
                taskId: task.id,
                dueDate: dueDateStr,
                href: `/tasks?taskId=${task.id}`,
              },
              dedupeKey: `task.overdue_owner:${task.id}:${todayDateStr}`,
            });
          }
        }
      }

      // 2. Missed Check-Out reminders on working days once shift workEnd has passed
      const workEndMinutes = parseHhMmToMinutes(settings.workEnd);
      if (minutesSinceMidnight >= workEndMinutes) {
        const holidays = await this.prisma.holiday.findMany({
          where: {
            organizationId: org.id,
            holidayDate: new Date(`${todayDateStr}T00:00:00Z`),
          },
          select: { holidayDate: true },
        });
        const holidaySet = new Set(holidays.map((h) => toIsoDateString(h.holidayDate)));

        if (isOrgWorkingDate(todayDateStr, settings, holidaySet)) {
          const openRecords = await this.prisma.attendanceRecord.findMany({
            where: {
              organizationId: org.id,
              workDate: new Date(`${todayDateStr}T00:00:00Z`),
              checkInAt: { not: null },
              checkOutAt: null,
              employee: {
                employmentStatus: 'active',
              },
            },
            select: {
              employeeId: true,
              employee: {
                select: { userId: true },
              },
            },
          });

          for (const rec of openRecords) {
            if (!rec.employee.userId) continue;
            events.push({
              userId: rec.employee.userId,
              type: 'attendance.missed_checkout',
              title: `Remember to check out for ${todayDateStr}`,
              body: `Office hours ended at ${settings.workEnd}. Record your check-out in Attendance.`,
              payload: {
                workDate: todayDateStr,
                workEnd: settings.workEnd,
                href: '/attendance',
              },
              dedupeKey: `attendance.missed_checkout:${rec.employeeId}:${todayDateStr}`,
            });
            missedCheckOutCount += 1;
          }
        }
      }

      if (events.length > 0) {
        await NotificationsService.emitNotifications(this.prisma, {
          organizationId: org.id,
          events,
          now,
        });
      }
    }

    return {
      organizationsProcessed: organizations.length,
      taskDueSoonCount,
      taskOverdueCount,
      missedCheckOutCount,
      executedAt: now.toISOString(),
    };
  }
}
