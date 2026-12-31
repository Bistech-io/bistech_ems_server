import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import { hasPermission } from '../auth/permission.utils.js';
import { isDepartmentHeadRole } from '../auth/role.utils.js';
import { PrismaService } from '../database/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type {
  CreateSubTaskDto,
  SubTaskStatusValue,
  UpdateSubTaskDto,
} from './dto/sub-task.dto.js';
import { TasksRepository } from './tasks.repository.js';
import { buildTicketScope, isWholeProjectInScope, PROJECT_SCOPE_SELECT } from './ticket-scope.js';
import {
  computeSubTaskProgress,
  type SubTaskProgressStats,
} from './sub-task-progress.util.js';

export type SubTaskProgressDto = SubTaskProgressStats;

@Injectable()
export class SubTasksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tasksRepo: TasksRepository,
  ) {}

  private computeProgress(
    statuses: Array<{ status: SubTaskStatusValue | string }>,
  ): SubTaskProgressDto {
    return computeSubTaskProgress(statuses);
  }

  private mapSubTask(row: {
    id: string;
    taskId: string;
    title: string;
    description: string | null;
    status: string;
    completedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
    creator: { id: string; displayName: string; email: string };
  }) {
    return {
      id: row.id,
      taskId: row.taskId,
      title: row.title,
      description: row.description,
      status: row.status,
      creator: row.creator,
      completedAt: row.completedAt ? row.completedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async assertCanManageSubTasks(
    taskId: string,
    caller: AuthenticatedUser,
  ) {
    const orgId = caller.organizationId;
    const isSuperAdmin =
      hasPermission(caller, 'task.manage', 'org') ||
      hasPermission(caller, 'task.read', 'org');
    const isDeptHead =
      isDepartmentHeadRole(caller.roles) ||
      (!isSuperAdmin &&
        (hasPermission(caller, 'task.manage', 'department') ||
          hasPermission(caller, 'task.read', 'department')));
    const callerCtx = await this.tasksRepo.findCallerEmployeeContext(
      orgId,
      caller.userId,
    );

    const task = await this.prisma.task.findUnique({
      where: {
        organizationId_id: { organizationId: orgId, id: taskId },
      },
      select: {
        id: true,
        title: true,
        departmentId: true,
        createdBy: true,
        project: { select: PROJECT_SCOPE_SELECT },
        assignments: {
          where: { status: { not: 'cancelled' } },
          select: {
            employeeId: true,
            employee: { select: { userId: true } },
          },
        },
      },
    });

    if (!task) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Task not found',
      });
    }

    const isCreator = task.createdBy === caller.userId;
    const isAssignee =
      callerCtx.employeeId !== null &&
      task.assignments.some((a) => a.employeeId === callerCtx.employeeId);
    const isManagedHead =
      (isDeptHead && callerCtx.headedDepartmentIds.includes(task.departmentId)) ||
      isWholeProjectInScope(buildTicketScope(caller, callerCtx), task.project);

    if (!isSuperAdmin && !isManagedHead && !isCreator && !isAssignee) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message:
          'Only the task creator, assigned employees, or authorized admins can manage sub-tasks',
      });
    }

    return task;
  }

  async createSubTask(
    taskId: string,
    dto: CreateSubTaskDto,
    caller: AuthenticatedUser,
  ) {
    const task = await this.assertCanManageSubTasks(taskId, caller);
    const orgId = caller.organizationId;
    const now = new Date();

    return this.prisma.$transaction(async (tx) => {
      const created = await tx.subTask.create({
        data: {
          organizationId: orgId,
          taskId,
          createdBy: caller.userId,
          title: dto.title,
          description: dto.description ?? null,
          status: dto.status,
          completedAt: dto.status === 'COMPLETED' ? now : null,
        },
        include: {
          creator: { select: { id: true, displayName: true, email: true } },
        },
      });

      const allStatuses = await tx.subTask.findMany({
        where: { organizationId: orgId, taskId },
        select: { status: true },
      });

      await tx.auditLog.create({
        data: {
          organizationId: orgId,
          actorUserId: caller.userId,
          action: 'task.sub_task_created',
          entityType: 'sub_task',
          entityId: created.id,
          metadata: { taskId, status: created.status },
        },
      });

      const recipientIds = new Set<string>();
      if (task.createdBy) recipientIds.add(task.createdBy);
      for (const a of task.assignments) {
        if (a.employee?.userId) recipientIds.add(a.employee.userId);
      }

      if (recipientIds.size > 0) {
        const taskLabel = task.title ? `${task.title}: ` : '';
        await NotificationsService.emitNotifications(tx, {
          organizationId: orgId,
          excludeUserId: caller.userId,
          events: Array.from(recipientIds).map((uid) => ({
            userId: uid,
            type: 'task.sub_task_added',
            title: `New sub-task on ${taskLabel}${dto.title}`,
            body: dto.description ?? null,
            payload: {
              taskId,
              subTaskId: created.id,
              href: `/tasks?taskId=${taskId}`,
            },
            dedupeKey: `task.sub_task_added:${created.id}:${uid}`,
          })),
        });
      }

      return {
        ...this.mapSubTask(created),
        progress: this.computeProgress(allStatuses),
      };
    });
  }

  async listSubTasks(taskId: string, caller: AuthenticatedUser) {
    await this.assertCanManageSubTasks(taskId, caller);

    const rows = await this.prisma.subTask.findMany({
      where: {
        organizationId: caller.organizationId,
        taskId,
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: {
        creator: { select: { id: true, displayName: true, email: true } },
      },
    });

    return {
      items: rows.map((row) => this.mapSubTask(row)),
      progress: this.computeProgress(rows),
    };
  }

  async updateSubTask(
    taskId: string,
    subTaskId: string,
    dto: UpdateSubTaskDto,
    caller: AuthenticatedUser,
  ) {
    const task = await this.assertCanManageSubTasks(taskId, caller);
    const orgId = caller.organizationId;

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.subTask.findFirst({
        where: {
          id: subTaskId,
          taskId,
          organizationId: orgId,
        },
      });

      if (!existing) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Sub-task not found',
        });
      }

      const nextStatus = dto.status ?? existing.status;
      const completedAt =
        dto.status === undefined
          ? existing.completedAt
          : dto.status === 'COMPLETED'
            ? existing.completedAt ?? new Date()
            : null;

      const updated = await tx.subTask.update({
        where: { id: existing.id },
        data: {
          ...(dto.title !== undefined ? { title: dto.title } : {}),
          ...(dto.description !== undefined ? { description: dto.description } : {}),
          status: nextStatus,
          completedAt,
        },
        include: {
          creator: { select: { id: true, displayName: true, email: true } },
        },
      });

      const allStatuses = await tx.subTask.findMany({
        where: { organizationId: orgId, taskId },
        select: { status: true },
      });

      const progress = this.computeProgress(allStatuses);

      await tx.auditLog.create({
        data: {
          organizationId: orgId,
          actorUserId: caller.userId,
          action: 'task.sub_task_updated',
          entityType: 'sub_task',
          entityId: updated.id,
          metadata: { taskId, status: updated.status },
        },
      });

      if (
        dto.status === 'COMPLETED' &&
        existing.status !== 'COMPLETED' &&
        progress.total > 0 &&
        progress.completed === progress.total
      ) {
        const recipientIds = new Set<string>();
        if (task.createdBy) recipientIds.add(task.createdBy);
        for (const a of task.assignments) {
          if (a.employee?.userId) recipientIds.add(a.employee.userId);
        }

        if (recipientIds.size > 0) {
          const ts = Date.now();
          await NotificationsService.emitNotifications(tx, {
            organizationId: orgId,
            excludeUserId: caller.userId,
            events: Array.from(recipientIds).map((uid) => ({
              userId: uid,
              type: 'task.sub_tasks_completed',
              title: `All sub-tasks completed (${progress.total}/${progress.total})${task.title ? `: ${task.title}` : ''}`,
              body: `Last completed item: ${updated.title}`,
              payload: {
                taskId,
                subTaskId: updated.id,
                completed: progress.completed,
                total: progress.total,
                href: `/tasks?taskId=${taskId}`,
              },
              dedupeKey: `task.sub_tasks_completed:${taskId}:${uid}:${ts}`,
            })),
          });
        }
      }

      return {
        ...this.mapSubTask(updated),
        progress,
      };
    });
  }

  async deleteSubTask(
    taskId: string,
    subTaskId: string,
    caller: AuthenticatedUser,
  ) {
    await this.assertCanManageSubTasks(taskId, caller);
    const orgId = caller.organizationId;

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.subTask.findFirst({
        where: {
          id: subTaskId,
          taskId,
          organizationId: orgId,
        },
      });

      if (!existing) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Sub-task not found',
        });
      }

      await tx.subTask.delete({
        where: { id: existing.id },
      });

      const allStatuses = await tx.subTask.findMany({
        where: { organizationId: orgId, taskId },
        select: { status: true },
      });

      await tx.auditLog.create({
        data: {
          organizationId: orgId,
          actorUserId: caller.userId,
          action: 'task.sub_task_deleted',
          entityType: 'sub_task',
          entityId: existing.id,
          metadata: { taskId },
        },
      });

      return {
        id: existing.id,
        progress: this.computeProgress(allStatuses),
      };
    });
  }
}
