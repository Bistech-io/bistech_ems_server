import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import { hasPermission } from '../auth/permission.utils.js';
import { isDepartmentHeadRole } from '../auth/role.utils.js';
import { PrismaService } from '../database/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type {
  AssignTaskDto,
  CancelTaskDto,
  CreateTaskDto,
  DeleteOldTasksQueryDto,
  ListTasksQueryDto,
  TaskOlderThanRange,
  UpdateTaskDto,
} from './dto/task.dto.js';
import type {
  DepartmentBoardQueryDto,
  MyTasksQueryDto,
  TeamBoardQueryDto,
} from './dto/task-board.dto.js';
import { TasksRepository } from './tasks.repository.js';
import { computeSubTaskProgress } from './sub-task-progress.util.js';
import { cancelHandover, checkProjectFinished } from './project-finish.js';
import { assertNoTaskLoop, lockTaskLinks } from './task-links.js';
import {
  buildTicketScope,
  isTicketInScope,
  isTicketVisible,
  isWholeProjectInScope,
  PROJECT_SCOPE_SELECT,
  ticketScopeWhere,
} from './ticket-scope.js';

@Injectable()
export class TasksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tasksRepo: TasksRepository,
  ) {}

  private hashPayload(payload: unknown): string {
    return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  }

  private computeProgress(assignments: { status: string }[]) {
    const active = assignments.filter((a) => a.status !== 'cancelled');
    const done = active.filter((a) => a.status === 'done').length;
    return { done, total: active.length };
  }

  private getOlderThanCutoff(range: TaskOlderThanRange): Date {
    const cutoff = new Date();
    switch (range) {
      case '1w':
        cutoff.setUTCDate(cutoff.getUTCDate() - 7);
        break;
      case '2w':
        cutoff.setUTCDate(cutoff.getUTCDate() - 14);
        break;
      case '1m':
        cutoff.setUTCMonth(cutoff.getUTCMonth() - 1);
        break;
      case '2m':
        cutoff.setUTCMonth(cutoff.getUTCMonth() - 2);
        break;
    }
    return cutoff;
  }

  private buildCreatedAtFilter(params: {
    ageBucket?: 'recent' | 'older' | 'all';
    olderThan?: TaskOlderThanRange;
    createdFrom?: string;
    createdTo?: string;
  }): { gte?: Date; lte?: Date; lt?: Date } | undefined {
    if (params.olderThan) {
      return { lt: this.getOlderThanCutoff(params.olderThan) };
    }
    if (params.createdFrom || params.createdTo) {
      const range: { gte?: Date; lte?: Date } = {};
      if (params.createdFrom) {
        range.gte = new Date(`${params.createdFrom}T00:00:00.000Z`);
      }
      if (params.createdTo) {
        range.lte = new Date(`${params.createdTo}T23:59:59.999Z`);
      }
      return range;
    }
    if (params.ageBucket === 'recent') {
      return { gte: this.getOlderThanCutoff('2m') };
    }
    if (params.ageBucket === 'older') {
      return { lt: this.getOlderThanCutoff('2m') };
    }
    return undefined;
  }

  /** Deletes tickets with everything that hangs on them. */
  async deleteTasksInTransaction(
    tx: any,
    orgId: string,
    taskIds: string[],
  ): Promise<void> {
    if (taskIds.length === 0) return;

    await tx.subTask.deleteMany({
      where: { organizationId: orgId, taskId: { in: taskIds } },
    });
    await tx.taskComment.deleteMany({
      where: { organizationId: orgId, taskId: { in: taskIds } },
    });

    const assignments: Array<{ id: string }> = await tx.taskAssignment.findMany({
      where: { organizationId: orgId, taskId: { in: taskIds } },
      select: { id: true },
    });
    const assignmentIds = assignments.map((a) => a.id);

    if (assignmentIds.length > 0) {
      await tx.taskSubmission.deleteMany({
        where: { organizationId: orgId, assignmentId: { in: assignmentIds } },
      });
      await tx.taskStatusEvent.deleteMany({
        where: { organizationId: orgId, assignmentId: { in: assignmentIds } },
      });
      await tx.taskAssignment.deleteMany({
        where: { organizationId: orgId, id: { in: assignmentIds } },
      });
    }

    await tx.task.deleteMany({
      where: { organizationId: orgId, id: { in: taskIds } },
    });
  }

  /** The phase, its project and the department of a new ticket (FSD 2.7). */
  private async resolveProjectTarget(
    phaseId: string,
    departmentId: string | undefined,
    caller: AuthenticatedUser,
    callerCtx: Awaited<ReturnType<TasksRepository['findCallerEmployeeContext']>>,
  ) {
    const organizationId = caller.organizationId;
    const scope = buildTicketScope(caller, callerCtx);
    const phase = await this.prisma.projectPhase.findFirst({
      where: { organizationId, id: phaseId },
      select: { project: { select: { ...PROJECT_SCOPE_SELECT, id: true, key: true } } },
    });
    const project = phase?.project;
    // Anyone with the project, or one of its tickets, in scope can add to it.
    const allowed =
      project &&
      (isWholeProjectInScope(scope, project) ||
        (await this.prisma.task.count({
          where: {
            organizationId,
            projectId: project.id,
            status: 'active',
            AND: [ticketScopeWhere(scope)],
          },
        })) > 0);
    if (!allowed) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Project phase not found' });
    }
    if (departmentId) {
      const department = await this.prisma.department.findFirst({
        where: { organizationId, id: departmentId, archivedAt: null },
        select: { id: true },
      });
      if (!department) {
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'Department not found' });
      }
    }
    return {
      phaseId,
      projectId: project.id,
      key: project.key,
      departmentId: departmentId ?? project.departmentId,
    };
  }

  /** KEY-1, KEY-2, ... The project row is locked, so two new tickets never get the same one. */
  private async nextTicketRef(
    tx: Prisma.TransactionClient,
    organizationId: string,
    target: { projectId: string; key: string },
  ): Promise<string> {
    const locked = await tx.$queryRaw<unknown[]>`
      SELECT id FROM projects
      WHERE id = ${target.projectId}::uuid AND organization_id = ${organizationId}::uuid
      FOR UPDATE`;
    if (locked.length === 0) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Project phase not found' });
    }
    const rows = await tx.$queryRaw<Array<{ next: number }>>`
      SELECT (COALESCE(MAX(substring(ref FROM '-([0-9]{1,8})$')::int), 0) + 1)::int AS next
      FROM tasks
      WHERE organization_id = ${organizationId}::uuid AND project_id = ${target.projectId}::uuid`;
    return `${target.key}-${rows[0].next}`;
  }

  /** Links a new ticket. Tickets that will wait for it are changed, so they must be in scope. */
  private async linkNewTask(
    tx: Prisma.TransactionClient,
    taskId: string,
    dto: CreateTaskDto,
    caller: AuthenticatedUser,
    callerCtx: Awaited<ReturnType<TasksRepository['findCallerEmployeeContext']>>,
  ): Promise<void> {
    const organizationId = caller.organizationId;
    const dependsOn = [...new Set(dto.dependsOn ?? [])];
    const blocks = [...new Set(dto.blocks ?? [])];

    const [blockers, waiting] = await Promise.all([
      tx.task.count({ where: { organizationId, status: 'active', id: { in: dependsOn } } }),
      tx.task.count({
        where: {
          organizationId,
          status: 'active',
          id: { in: blocks },
          AND: [ticketScopeWhere(buildTicketScope(caller, callerCtx))],
        },
      }),
    ]);
    if (blockers !== dependsOn.length || waiting !== blocks.length) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'A linked ticket was not found' });
    }
    for (const [blockerTaskId, blockedTaskId] of [
      ...dependsOn.map((id) => [id, taskId]),
      ...blocks.map((id) => [taskId, id]),
    ]) {
      await assertNoTaskLoop(tx, organizationId, blockerTaskId, blockedTaskId);
      await tx.taskDependency.create({
        data: { organizationId, blockerTaskId, blockedTaskId, createdBy: caller.userId },
      });
    }
  }

  async createTask(
    dto: CreateTaskDto,
    caller: AuthenticatedUser,
    idempotencyKey?: string,
  ) {
    const orgId = caller.organizationId;
    const isSuperAdmin =
      caller.roles.includes('super_admin') || hasPermission(caller, 'task.manage', 'org');
    const isDeptHead =
      isDepartmentHeadRole(caller.roles) ||
      (!isSuperAdmin &&
        (hasPermission(caller, 'task.manage', 'department') ||
          hasPermission(caller, 'task.assign', 'department')));
    const requestHash = this.hashPayload(dto);

    if (idempotencyKey) {
      const existingKey = await this.prisma.idempotencyKey.findUnique({
        where: {
          organizationId_userId_key: {
            organizationId: orgId,
            userId: caller.userId,
            key: idempotencyKey,
          },
        },
      });

      if (existingKey && existingKey.expiresAt > new Date()) {
        if (existingKey.requestHash !== requestHash) {
          throw new UnprocessableEntityException({
            code: 'IDEMPOTENCY_KEY_REUSED',
            message: 'Idempotency-Key reused with a different request payload',
          });
        }
        if (existingKey.responseBody) {
          return existingKey.responseBody;
        }
      }
    }

    const callerCtx = await this.tasksRepo.findCallerEmployeeContext(orgId, caller.userId);

    const target = dto.phaseId
      ? await this.resolveProjectTarget(dto.phaseId, dto.departmentId, caller, callerCtx)
      : null;

    let departmentId: string;
    let teamId: string | null = null;
    let requiresReview: boolean;
    let assignees: { employeeId: string; userId: string }[] = [];

    if (dto.assignmentType === 'self') {
      if (!callerCtx.employeeId || !callerCtx.departmentId || !callerCtx.isActive) {
        throw new UnprocessableEntityException({
          code: 'ASSIGNEE_INACTIVE',
          message: 'Active employee profile is required to create a self task',
        });
      }
      departmentId = callerCtx.departmentId;
      requiresReview = dto.requiresReview ?? false;
      assignees = [{ employeeId: callerCtx.employeeId, userId: caller.userId }];
    } else if (dto.assignmentType === 'individual') {
      const requestedIds = Array.from(
        new Set([
          ...(dto.assigneeId ? [dto.assigneeId] : []),
          ...(dto.assigneeIds ?? []),
        ]),
      );

      const targetEmps =
        requestedIds.length === 1
          ? (() =>
              this.prisma.employee
                .findFirst({
                  where: { organizationId: orgId, id: requestedIds[0] },
                  select: {
                    id: true,
                    userId: true,
                    departmentId: true,
                    employmentStatus: true,
                  },
                })
                .then((emp) => (emp ? [emp] : [])))()
          : this.prisma.employee.findMany({
              where: { organizationId: orgId, id: { in: requestedIds } },
              select: {
                id: true,
                userId: true,
                departmentId: true,
                employmentStatus: true,
              },
            });

      const resolvedEmps = await targetEmps;
      const empById = new Map(resolvedEmps.map((e) => [e.id, e]));

      for (const id of requestedIds) {
        const targetEmp = empById.get(id);
        if (!targetEmp) {
          throw new NotFoundException({
            code: 'NOT_FOUND',
            message: 'Assignee employee not found',
          });
        }
        if (targetEmp.employmentStatus !== 'active') {
          throw new UnprocessableEntityException({
            code: 'ASSIGNEE_INACTIVE',
            message: 'Cannot assign task to an inactive employee',
          });
        }
      }

      departmentId = empById.get(requestedIds[0])!.departmentId;
      requiresReview = dto.requiresReview ?? true;
      assignees = requestedIds.map((id) => {
        const emp = empById.get(id)!;
        return { employeeId: emp.id, userId: emp.userId };
      });
    } else if (dto.assignmentType === 'unassigned') {
      // The schema allows this only together with a phase.
      departmentId = target!.departmentId;
      requiresReview = dto.requiresReview ?? true;
    } else {
      if (!isSuperAdmin && !isDeptHead) {
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message: 'Only Super Admins or Department Heads can assign tasks to teams',
        });
      }

      const team = await this.prisma.team.findFirst({
        where: {
          organizationId: orgId,
          id: dto.teamId!,
          archivedAt: null,
        },
        select: {
          id: true,
          departmentId: true,
          members: {
            where: {
              removedAt: null,
              employee: { employmentStatus: 'active' },
            },
            select: {
              employee: { select: { id: true, userId: true } },
            },
          },
        },
      });

      if (!team) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Team not found',
        });
      }
      if (!isSuperAdmin && !callerCtx.headedDepartmentIds.includes(team.departmentId)) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Team not found',
        });
      }
      if (team.members.length === 0) {
        throw new UnprocessableEntityException({
          code: 'TEAM_EMPTY',
          message: 'Cannot assign task to an empty team',
        });
      }

      departmentId = team.departmentId;
      teamId = team.id;
      requiresReview = dto.requiresReview ?? true;
      assignees = team.members.map((m) => ({
        employeeId: m.employee.id,
        userId: m.employee.userId,
      }));
    }

    if (target) departmentId = target.departmentId;

    const createdTask = await this.prisma.$transaction(async (tx) => {
      // Locks go links, tickets, project everywhere, so two changes cannot deadlock.
      const linked = [...(dto.dependsOn ?? []), ...(dto.blocks ?? [])];
      if (linked.length > 0) {
        await lockTaskLinks(tx, orgId);
        await tx.$queryRaw`
          SELECT id FROM tasks
          WHERE organization_id = ${orgId}::uuid AND id = ANY(${linked}::uuid[])
          ORDER BY id
          FOR KEY SHARE`;
      }
      const ref = target ? await this.nextTicketRef(tx, orgId, target) : null;
      const task = await tx.task.create({
        data: {
          organizationId: orgId,
          title: dto.title,
          description: dto.description ?? null,
          priority: dto.priority,
          dueDate: dto.dueDate ? new Date(`${dto.dueDate}T00:00:00Z`) : null,
          assignmentType: dto.assignmentType,
          teamId,
          departmentId,
          requiresReview,
          status: 'active',
          createdBy: caller.userId,
          ...(target ? { projectId: target.projectId, phaseId: target.phaseId, ref } : {}),
        },
        include: {
          department: { select: { id: true, name: true } },
          team: { select: { id: true, name: true } },
        },
      });
      if (target) await cancelHandover(tx, orgId, target.projectId);
      if (linked.length > 0) {
        await this.linkNewTask(tx, task.id, dto, caller, callerCtx);
      }

      const assignmentRows = await tx.taskAssignment.createManyAndReturn({
        data: assignees.map((assignee) => ({
          organizationId: orgId,
          taskId: task.id,
          employeeId: assignee.employeeId,
          status: 'todo' as const,
        })),
        select: {
          id: true,
          status: true,
          employeeId: true,
          employee: {
            select: {
              id: true,
              employeeCode: true,
              firstName: true,
              lastName: true,
            },
          },
        },
      });
      const assignmentByEmployee = new Map(assignmentRows.map((row) => [row.employeeId, row]));

      const createdAssignments = assignees.map(({ employeeId }) => {
        const row = assignmentByEmployee.get(employeeId)!;
        return {
          id: row.id,
          status: row.status,
          employee: {
            id: employeeId,
            employeeCode: row.employee.employeeCode,
            fullName: `${row.employee.firstName} ${row.employee.lastName}`.trim(),
          },
        };
      });

      await tx.taskStatusEvent.createMany({
        data: [
          ...createdAssignments.map((assignment) => ({ assignmentId: assignment.id })),
          ...(createdAssignments.length === 0 ? [{ taskId: task.id }] : []),
        ].map((eventTarget) => ({
          organizationId: orgId,
          ...eventTarget,
          fromStatus: null,
          toStatus: 'todo' as const,
          actorUserId: caller.userId,
        })),
      });

      // The task id is brand new, so these dedupe keys cannot exist yet and one insert is enough.
      await NotificationsService.emitNotifications(tx, {
        organizationId: orgId,
        excludeUserId: caller.userId,
        events: assignees.map((assignee) => ({
          userId: assignee.userId,
          type: 'task.assigned',
          title: `New task assigned: ${task.title}`,
          body: `Priority: ${task.priority}`,
          payload: {
            taskId: task.id,
            assignmentId: assignmentByEmployee.get(assignee.employeeId)!.id,
            href: `/tasks?taskId=${task.id}`,
          },
          dedupeKey: `task.assigned:${task.id}:${assignee.userId}`,
        })),
      });

      // Sub-tasks are listed by creation time, so each row gets its own millisecond to keep
      // the order the user entered them in.
      const subTaskBase = Date.now();
      const subTaskRows = dto.subTasks?.length
        ? await tx.subTask.createManyAndReturn({
            data: dto.subTasks.map((sub, index) => {
              const status = sub.status ?? 'PENDING';
              return {
                organizationId: orgId,
                taskId: task.id,
                createdBy: caller.userId,
                title: sub.title,
                description: sub.description ?? null,
                status,
                completedAt: status === 'COMPLETED' ? new Date(subTaskBase) : null,
                createdAt: new Date(subTaskBase + index),
              };
            }),
          })
        : [];
      const createdSubTasks = subTaskRows
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((sub) => ({
          id: sub.id,
          taskId: sub.taskId,
          title: sub.title,
          description: sub.description,
          status: sub.status,
          completedAt: sub.completedAt ? sub.completedAt.toISOString() : null,
          createdAt: sub.createdAt.toISOString(),
          updatedAt: sub.updatedAt.toISOString(),
        }));

      await tx.auditLog.create({
        data: {
          organizationId: orgId,
          actorUserId: caller.userId,
          action: 'task.created',
          entityType: 'task',
          entityId: task.id,
          metadata: {
            assignmentType: dto.assignmentType,
            departmentId,
            teamId,
            assigneeCount: assignees.length,
            subTaskCount: createdSubTasks.length,
          },
        },
      });

      const responseData = {
        id: task.id,
        title: task.title,
        description: task.description,
        priority: task.priority,
        dueDate: task.dueDate ? task.dueDate.toISOString().slice(0, 10) : null,
        assignmentType: task.assignmentType,
        requiresReview: task.requiresReview,
        status: task.status,
        ref,
        projectId: target?.projectId ?? null,
        phaseId: target?.phaseId ?? null,
        department: task.department,
        team: task.team,
        progress: { done: 0, total: assignees.length },
        subTaskProgress: computeSubTaskProgress(createdSubTasks),
        subTasks: createdSubTasks,
        assignments: createdAssignments,
        createdAt: task.createdAt.toISOString(),
      };

      if (idempotencyKey) {
        const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
        await tx.idempotencyKey.upsert({
          where: {
            organizationId_userId_key: {
              organizationId: orgId,
              userId: caller.userId,
              key: idempotencyKey,
            },
          },
          update: {
            requestHash,
            responseStatus: 201,
            responseBody: responseData,
            expiresAt,
          },
          create: {
            organizationId: orgId,
            userId: caller.userId,
            key: idempotencyKey,
            requestHash,
            responseStatus: 201,
            responseBody: responseData,
            expiresAt,
          },
        });
      }

      return responseData;
    });

    return createdTask;
  }

  async listTasks(caller: AuthenticatedUser, query: ListTasksQueryDto) {
    const orgId = caller.organizationId;
    const isSuperAdmin = hasPermission(caller, 'task.read', 'org');
    const isDeptHead =
      isDepartmentHeadRole(caller.roles) ||
      (!isSuperAdmin && hasPermission(caller, 'task.read', 'department'));
    // Org-wide callers are not filtered by department, so their employee context is not needed.
    const callerCtx = isSuperAdmin
      ? { employeeId: null, departmentId: null, headedDepartmentIds: [] as string[] }
      : await this.tasksRepo.findCallerEmployeeContext(orgId, caller.userId);

    const where: Record<string, unknown> = {
      organizationId: orgId,
    };

    if (!isSuperAdmin) {
      if (isDeptHead && callerCtx.headedDepartmentIds.length > 0) {
        where.OR = [
          { departmentId: { in: callerCtx.headedDepartmentIds } },
          { createdBy: caller.userId },
          ...(callerCtx.employeeId
            ? [{ assignments: { some: { employeeId: callerCtx.employeeId } } }]
            : []),
        ];
      } else {
        where.OR = [
          { createdBy: caller.userId },
          ...(callerCtx.employeeId
            ? [{ assignments: { some: { employeeId: callerCtx.employeeId } } }]
            : []),
        ];
      }
    }

    if (!isSuperAdmin) {
      // Also every ticket of the projects the caller created or whose department they head.
      const projectScope = ticketScopeWhere(buildTicketScope(caller, callerCtx)).OR ?? [];
      where.OR = [...(where.OR as unknown[]), ...projectScope];
    }

    if (query.status) where.status = query.status;
    if (query.priority) where.priority = query.priority;
    if (query.teamId) where.teamId = query.teamId;
    if (query.departmentId) where.departmentId = query.departmentId;
    if (query.createdBy) where.createdBy = query.createdBy;
    if (query.assigneeId) {
      where.assignments = { some: { employeeId: query.assigneeId } };
    }

    if (query.dueFrom || query.dueTo || query.overdue === 'true') {
      const dueDateFilter: Record<string, unknown> = {};
      if (query.dueFrom) dueDateFilter.gte = new Date(`${query.dueFrom}T00:00:00Z`);
      if (query.dueTo) dueDateFilter.lte = new Date(`${query.dueTo}T00:00:00Z`);
      if (query.overdue === 'true') {
        const todayIso = new Date().toISOString().slice(0, 10);
        dueDateFilter.lt = new Date(`${todayIso}T00:00:00Z`);
        where.status = 'active';
      }
      where.dueDate = dueDateFilter;
    }

    const createdAtFilter = this.buildCreatedAtFilter(query);
    if (createdAtFilter) {
      where.createdAt = createdAtFilter;
    }

    const skip = (query.page - 1) * query.limit;
    const orderBy = { [query.sort]: query.order };

    const [total, tasks] = await Promise.all([
      this.prisma.task.count({ where }),
      this.prisma.task.findMany({
        where,
        skip,
        take: query.limit,
        orderBy,
        include: {
          department: { select: { id: true, name: true } },
          team: { select: { id: true, name: true } },
          creator: { select: { id: true, displayName: true } },
          assignments: {
            select: {
              id: true,
              status: true,
              employee: {
                select: {
                  id: true,
                  employeeCode: true,
                  firstName: true,
                  lastName: true,
                },
              },
            },
          },
          subTasks: {
            select: { status: true },
          },
        },
      }),
    ]);

    return {
      items: tasks.map((t) => ({
        id: t.id,
        title: t.title,
        description: t.description,
        priority: t.priority,
        dueDate: t.dueDate ? t.dueDate.toISOString().slice(0, 10) : null,
        assignmentType: t.assignmentType,
        requiresReview: t.requiresReview,
        status: t.status,
        department: t.department,
        team: t.team,
        creator: t.creator,
        progress: this.computeProgress(t.assignments),
        subTaskProgress: computeSubTaskProgress(t.subTasks ?? []),
        assignments: t.assignments.map((a) => ({
          id: a.id,
          status: a.status,
          employee: a.employee
            ? {
                id: a.employee.id,
                employeeCode: a.employee.employeeCode,
                fullName: `${a.employee.firstName} ${a.employee.lastName}`.trim(),
              }
            : { id: '', employeeCode: '', fullName: '' },
        })),
        createdAt: t.createdAt.toISOString(),
      })),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit),
      },
    };
  }

  async getTaskById(taskId: string, caller: AuthenticatedUser) {
    const orgId = caller.organizationId;
    const isSuperAdmin = hasPermission(caller, 'task.read', 'org');
    const isDeptHead =
      isDepartmentHeadRole(caller.roles) ||
      (!isSuperAdmin && hasPermission(caller, 'task.read', 'department'));
    const [callerCtx, task] = await Promise.all([
      this.tasksRepo.findCallerEmployeeContext(orgId, caller.userId),
      this.prisma.task.findUnique({
        where: {
          organizationId_id: { organizationId: orgId, id: taskId },
        },
        include: {
          department: { select: { id: true, name: true } },
          team: { select: { id: true, name: true } },
          creator: { select: { id: true, displayName: true, email: true } },
          project: {
            select: { ...PROJECT_SCOPE_SELECT, id: true, key: true, name: true },
          },
          phase: { select: { id: true, name: true } },
          waitsFor: {
            select: {
              blocker: { select: { id: true, ref: true, title: true, workflowStatus: true } },
            },
          },
          blocks: {
            select: {
              blocked: { select: { id: true, ref: true, title: true, workflowStatus: true } },
            },
          },
          assignments: {
            include: {
              employee: {
                select: {
                  id: true,
                  employeeCode: true,
                  firstName: true,
                  lastName: true,
                },
              },
            },
          },
          subTasks: {
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            include: {
              creator: { select: { id: true, displayName: true, email: true } },
            },
          },
        },
      }),
    ]);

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
      isDeptHead && callerCtx.headedDepartmentIds.includes(task.departmentId);
    const isVisible = isTicketVisible(buildTicketScope(caller, callerCtx), task);

    if (!isSuperAdmin && !isManagedHead && !isCreator && !isAssignee && !isVisible) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Task not found',
      });
    }

    const taskSubTasks = task.subTasks ?? [];

    return {
      id: task.id,
      title: task.title,
      description: task.description,
      priority: task.priority,
      dueDate: task.dueDate ? task.dueDate.toISOString().slice(0, 10) : null,
      assignmentType: task.assignmentType,
      requiresReview: task.requiresReview,
      status: task.status,
      ref: task.ref ?? null,
      workflowStatus: task.workflowStatus,
      project: task.project
        ? { id: task.project.id, key: task.project.key, name: task.project.name }
        : null,
      phase: task.phase ?? null,
      waitsFor: (task.waitsFor ?? []).map((d) => d.blocker),
      blocks: (task.blocks ?? []).map((d) => d.blocked),
      cancelledAt: task.cancelledAt ? task.cancelledAt.toISOString() : null,
      cancelReason: task.cancelReason,
      department: task.department,
      team: task.team,
      creator: task.creator,
      progress: this.computeProgress(task.assignments),
      subTaskProgress: computeSubTaskProgress(taskSubTasks),
      subTasks: taskSubTasks.map((st) => ({
        id: st.id,
        taskId: st.taskId,
        title: st.title,
        description: st.description,
        status: st.status,
        creator: st.creator,
        completedAt: st.completedAt ? st.completedAt.toISOString() : null,
        createdAt: st.createdAt.toISOString(),
        updatedAt: st.updatedAt.toISOString(),
      })),
      assignments: task.assignments.map((a) => ({
        id: a.id,
        status: a.status,
        employee: {
          id: a.employee.id,
          employeeCode: a.employee.employeeCode,
          fullName: `${a.employee.firstName} ${a.employee.lastName}`.trim(),
        },
      })),
      createdAt: task.createdAt.toISOString(),
      updatedAt: task.updatedAt.toISOString(),
    };
  }

  async updateTask(taskId: string, dto: UpdateTaskDto, caller: AuthenticatedUser) {
    const orgId = caller.organizationId;
    const isSuperAdmin = hasPermission(caller, 'task.manage', 'org');
    const isDeptHead =
      isDepartmentHeadRole(caller.roles) ||
      (!isSuperAdmin && hasPermission(caller, 'task.manage', 'department'));
    const callerCtx = await this.tasksRepo.findCallerEmployeeContext(orgId, caller.userId);

    return this.prisma.$transaction(async (tx) => {
      const task = await tx.task.findUnique({
        where: { organizationId_id: { organizationId: orgId, id: taskId } },
        include: {
          assignments: {
            select: {
              id: true,
              status: true,
              employee: { select: { userId: true } },
              _count: { select: { submissions: true } },
            },
          },
          project: { select: PROJECT_SCOPE_SELECT },
        },
      });

      if (!task) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Task not found',
        });
      }

      const canManage =
        isSuperAdmin ||
        task.createdBy === caller.userId ||
        (isDeptHead && callerCtx.headedDepartmentIds.includes(task.departmentId)) ||
        isWholeProjectInScope(buildTicketScope(caller, callerCtx), task.project);

      if (!canManage) {
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message: 'You do not have permission to update this task',
        });
      }

      if (task.status === 'cancelled') {
        throw new ConflictException({
          code: 'TASK_CANCELLED',
          message: 'Cancelled tasks cannot be updated',
        });
      }

      if (
        dto.requiresReview !== undefined &&
        dto.requiresReview !== task.requiresReview
      ) {
        const hasSubmissions = task.assignments.some((a) => a._count.submissions > 0);
        if (hasSubmissions) {
          throw new ConflictException({
            code: 'REVIEW_SETTING_LOCKED',
            message: 'requiresReview cannot be changed after submissions exist',
          });
        }
      }

      const updateData: Record<string, unknown> = {};
      if (dto.title !== undefined) updateData.title = dto.title;
      if (dto.description !== undefined) updateData.description = dto.description;
      if (dto.priority !== undefined) updateData.priority = dto.priority;
      if (dto.dueDate !== undefined) {
        updateData.dueDate = dto.dueDate ? new Date(`${dto.dueDate}T00:00:00Z`) : null;
      }
      if (dto.requiresReview !== undefined) updateData.requiresReview = dto.requiresReview;

      const updated = await tx.task.update({
        where: { organizationId_id: { organizationId: orgId, id: taskId } },
        data: updateData,
        include: {
          department: { select: { id: true, name: true } },
          team: { select: { id: true, name: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId: orgId,
          actorUserId: caller.userId,
          action: 'task.updated',
          entityType: 'task',
          entityId: taskId,
          metadata: { updatedFields: Object.keys(updateData) },
        },
      });

      const significantUpdate =
        dto.title !== undefined ||
        dto.priority !== undefined ||
        dto.dueDate !== undefined;

      if (significantUpdate) {
        const timestampKey = Date.now();
        const events = task.assignments
          .filter(
            (a) =>
              a.status !== 'done' &&
              a.status !== 'cancelled' &&
              Boolean(a.employee?.userId),
          )
          .map((a) => ({
            userId: a.employee!.userId,
            type: 'task.updated',
            title: `Task updated: ${updated.title}`,
            body: `Updated fields: ${Object.keys(updateData).join(', ')}`,
            payload: {
              taskId,
              updatedFields: Object.keys(updateData),
              href: `/tasks?taskId=${taskId}`,
            },
            dedupeKey: `task.updated:${taskId}:${a.employee!.userId}:${timestampKey}`,
          }));

        await NotificationsService.emitNotifications(tx, {
          organizationId: orgId,
          excludeUserId: caller.userId,
          events,
        });
      }

      return {
        id: updated.id,
        title: updated.title,
        description: updated.description,
        priority: updated.priority,
        dueDate: updated.dueDate ? updated.dueDate.toISOString().slice(0, 10) : null,
        assignmentType: updated.assignmentType,
        requiresReview: updated.requiresReview,
        status: updated.status,
        department: updated.department,
        team: updated.team,
        progress: this.computeProgress(task.assignments),
        updatedAt: updated.updatedAt.toISOString(),
      };
    });
  }

  async cancelTask(taskId: string, dto: CancelTaskDto, caller: AuthenticatedUser) {
    const orgId = caller.organizationId;
    const isSuperAdmin = hasPermission(caller, 'task.manage', 'org');
    const isDeptHead =
      isDepartmentHeadRole(caller.roles) ||
      (!isSuperAdmin && hasPermission(caller, 'task.manage', 'department'));
    const callerCtx = await this.tasksRepo.findCallerEmployeeContext(orgId, caller.userId);

    return this.prisma.$transaction(async (tx) => {
      const task = await tx.task.findUnique({
        where: { organizationId_id: { organizationId: orgId, id: taskId } },
        include: {
          assignments: {
            select: {
              id: true,
              status: true,
              employee: { select: { userId: true } },
            },
          },
          project: { select: PROJECT_SCOPE_SELECT },
        },
      });

      if (!task) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Task not found',
        });
      }

      const canManage =
        isSuperAdmin ||
        task.createdBy === caller.userId ||
        (isDeptHead && callerCtx.headedDepartmentIds.includes(task.departmentId)) ||
        isWholeProjectInScope(buildTicketScope(caller, callerCtx), task.project);

      if (!canManage) {
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message: 'You do not have permission to cancel this task',
        });
      }

      if (task.status === 'cancelled') {
        throw new ConflictException({
          code: 'ALREADY_CANCELLED',
          message: 'Task is already cancelled',
        });
      }

      const now = new Date();
      const updated = await tx.task.update({
        where: { organizationId_id: { organizationId: orgId, id: taskId } },
        data: {
          status: 'cancelled',
          cancelledAt: now,
          cancelReason: dto.reason,
        },
      });

      const openAssignments = task.assignments.filter(
        (a) => a.status !== 'done' && a.status !== 'cancelled',
      );

      if (openAssignments.length > 0) {
        await tx.taskAssignment.updateMany({
          where: {
            organizationId: orgId,
            id: { in: openAssignments.map((a) => a.id) },
          },
          data: { status: 'cancelled' },
        });

        await tx.taskStatusEvent.createMany({
          data: openAssignments.map((a) => ({
            organizationId: orgId,
            assignmentId: a.id,
            fromStatus: a.status,
            toStatus: 'cancelled',
            actorUserId: caller.userId,
          })),
        });
      }

      await tx.auditLog.create({
        data: {
          organizationId: orgId,
          actorUserId: caller.userId,
          action: 'task.cancelled',
          entityType: 'task',
          entityId: taskId,
          metadata: {
            reason: dto.reason,
            cancelledAssignmentsCount: openAssignments.length,
          },
        },
      });

      const cancelTargets = openAssignments
        .filter((a) => Boolean(a.employee?.userId))
        .map((a) => ({
          userId: a.employee!.userId,
          type: 'task.cancelled',
          title: `Task cancelled: ${task.title}`,
          body: dto.reason,
          payload: {
            taskId,
            reason: dto.reason,
            href: `/tasks?taskId=${taskId}`,
          },
          dedupeKey: `task.cancelled:${taskId}:${a.employee!.userId}`,
          upsert: true,
        }));

      await NotificationsService.emitNotifications(tx, {
        organizationId: orgId,
        excludeUserId: caller.userId,
        events: cancelTargets,
      });

      return {
        id: updated.id,
        status: updated.status,
        cancelledAt: updated.cancelledAt?.toISOString() ?? now.toISOString(),
        cancelReason: updated.cancelReason,
        cancelledAssignmentsCount: openAssignments.length,
        projectFinished: await checkProjectFinished(
          tx,
          orgId,
          buildTicketScope(caller, callerCtx),
          task.projectId,
        ),
      };
    });
  }

  /** Permanently deletes a single task and its children (Super Admin only). */
  async deleteTask(taskId: string, caller: AuthenticatedUser) {
    if (!caller.roles.includes('super_admin')) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Only Super Admins can permanently delete tasks',
      });
    }

    const orgId = caller.organizationId;

    return this.prisma.$transaction(async (tx) => {
      const task = await tx.task.findUnique({
        where: { organizationId_id: { organizationId: orgId, id: taskId } },
        select: { id: true, title: true },
      });

      if (!task) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Task not found',
        });
      }

      await this.deleteTasksInTransaction(tx, orgId, [task.id]);

      await tx.auditLog.create({
        data: {
          organizationId: orgId,
          actorUserId: caller.userId,
          action: 'task.deleted',
          entityType: 'task',
          entityId: taskId,
          metadata: { title: task.title },
        },
      });

      return { id: taskId, deleted: true };
    });
  }

  /** Permanently deletes tasks matching an age preset or custom date range (Super Admin only). */
  async deleteOldTasks(caller: AuthenticatedUser, filter: DeleteOldTasksQueryDto = {}) {
    if (!caller.roles.includes('super_admin')) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Only Super Admins can purge old tasks',
      });
    }

    const orgId = caller.organizationId;
    const effectiveOlderThan =
      filter.olderThan ?? (!filter.createdFrom && !filter.createdTo ? '2m' : null);
    const createdAtFilter = this.buildCreatedAtFilter(filter) ?? {
      lt: this.getOlderThanCutoff('2m'),
    };

    return this.prisma.$transaction(async (tx) => {
      const oldTasks = await tx.task.findMany({
        where: {
          organizationId: orgId,
          createdAt: createdAtFilter,
        },
        select: { id: true },
      });

      if (oldTasks.length === 0) {
        return { deletedCount: 0 };
      }

      const taskIds = oldTasks.map((t) => t.id);
      await this.deleteTasksInTransaction(tx, orgId, taskIds);

      await tx.auditLog.create({
        data: {
          organizationId: orgId,
          actorUserId: caller.userId,
          action: 'task.old_purged',
          entityType: 'task',
          entityId: orgId,
          metadata: {
            deletedCount: taskIds.length,
            olderThan: effectiveOlderThan,
            createdFrom: filter.createdFrom ?? null,
            createdTo: filter.createdTo ?? null,
          },
        },
      });

      return { deletedCount: taskIds.length };
    });
  }

  /** Returns lightweight active employee options across the organization for task assignment. */
  async listAssigneeOptions(caller: AuthenticatedUser) {
    const employees = await this.prisma.employee.findMany({
      where: {
        organizationId: caller.organizationId,
        employmentStatus: 'active',
      },
      orderBy: [{ employeeCode: 'asc' }],
      select: {
        id: true,
        employeeCode: true,
        firstName: true,
        lastName: true,
        employmentStatus: true,
        department: { select: { id: true, name: true } },
        designation: { select: { id: true, title: true } },
      },
    });

    return employees.map((e) => ({
      id: e.id,
      employeeCode: e.employeeCode,
      firstName: e.firstName,
      lastName: e.lastName,
      fullName: `${e.firstName} ${e.lastName}`.trim(),
      employmentStatus: e.employmentStatus,
      department: e.department,
      designation: e.designation,
    }));
  }

  /** Assigns an existing active task to an active employee and returns updated task details. */
  async assignTask(taskId: string, dto: AssignTaskDto, caller: AuthenticatedUser) {
    const orgId = caller.organizationId;
    const scope = buildTicketScope(
      caller,
      await this.tasksRepo.findCallerEmployeeContext(orgId, caller.userId),
    );

    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT id FROM tasks
        WHERE id = ${taskId}::uuid AND organization_id = ${orgId}::uuid
        FOR UPDATE`;
      const task = await tx.task.findUnique({
        where: { organizationId_id: { organizationId: orgId, id: taskId } },
        include: {
          project: { select: PROJECT_SCOPE_SELECT },
          assignments: {
            select: { id: true, employeeId: true, status: true },
          },
        },
      });

      if (!task || !isTicketInScope(scope, task)) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Task not found',
        });
      }

      if (task.status === 'cancelled') {
        throw new ConflictException({
          code: 'TASK_CANCELLED',
          message: 'Cannot assign a cancelled task',
        });
      }

      const targetEmp = await tx.employee.findFirst({
        where: { organizationId: orgId, id: dto.assigneeId },
        select: {
          id: true,
          userId: true,
          departmentId: true,
          employmentStatus: true,
        },
      });

      if (!targetEmp) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Assignee employee not found',
        });
      }

      if (targetEmp.employmentStatus !== 'active') {
        throw new UnprocessableEntityException({
          code: 'ASSIGNEE_INACTIVE',
          message: 'Cannot assign task to an inactive employee',
        });
      }

      const existingAssignment = task.assignments.find(
        (a) => a.employeeId === targetEmp.id,
      );

      // A new person starts at the status the ticket already has.
      const startStatus = task.workflowStatus;
      const completedAt = startStatus === 'done' ? new Date() : null;

      if (task.assignmentType === 'unassigned') {
        await tx.task.update({
          where: { organizationId_id: { organizationId: orgId, id: task.id } },
          data: { assignmentType: 'individual' },
        });
      }
      if (task.assignmentType === 'self') {
        await tx.task.update({
          where: { organizationId_id: { organizationId: orgId, id: task.id } },
          data: { assignmentType: 'individual' },
        });

        const placeholderIds = task.assignments
          .filter((a) => a.employeeId !== targetEmp.id && a.status === 'todo')
          .map((a) => a.id);

        if (placeholderIds.length > 0) {
          await tx.taskAssignment.updateMany({
            where: { organizationId: orgId, id: { in: placeholderIds } },
            data: { status: 'cancelled' },
          });
          await tx.taskStatusEvent.createMany({
            data: placeholderIds.map((assignmentId) => ({
              organizationId: orgId,
              assignmentId,
              fromStatus: 'todo',
              toStatus: 'cancelled',
              actorUserId: caller.userId,
            })),
          });
        }
      }

      let assignmentId = existingAssignment?.id;
      if (existingAssignment && existingAssignment.status === 'cancelled') {
        await tx.taskAssignment.update({
          where: {
            organizationId_id: { organizationId: orgId, id: existingAssignment.id },
          },
          data: { status: startStatus, completedAt },
        });
        await tx.taskStatusEvent.create({
          data: {
            organizationId: orgId,
            assignmentId: existingAssignment.id,
            fromStatus: 'cancelled',
            toStatus: startStatus,
            actorUserId: caller.userId,
          },
        });
      } else if (!existingAssignment) {
        const createdAsg = await tx.taskAssignment.create({
          data: {
            organizationId: orgId,
            taskId: task.id,
            employeeId: targetEmp.id,
            status: startStatus,
            completedAt,
          },
        });
        assignmentId = createdAsg.id;

        await tx.taskStatusEvent.create({
          data: {
            organizationId: orgId,
            assignmentId: createdAsg.id,
            fromStatus: null,
            toStatus: startStatus,
            actorUserId: caller.userId,
          },
        });
      }

      if (assignmentId && targetEmp.userId !== caller.userId) {
        await NotificationsService.emitNotifications(tx, {
          organizationId: orgId,
          events: [
            {
              userId: targetEmp.userId,
              type: 'task.assigned',
              title: `New task assigned: ${task.title}`,
              body: `Priority: ${task.priority}`,
              payload: {
                taskId: task.id,
                assignmentId,
                href: `/tasks?taskId=${task.id}`,
              },
              dedupeKey: `task.assigned:${task.id}:${targetEmp.userId}`,
              upsert: true,
            },
          ],
        });
      }

      await tx.auditLog.create({
        data: {
          organizationId: orgId,
          actorUserId: caller.userId,
          action: 'task.assigned',
          entityType: 'task',
          entityId: task.id,
          metadata: {
            assigneeId: targetEmp.id,
            assignmentId,
          },
        },
      });
    });

    return this.getTaskById(taskId, caller);
  }

  async getMyTasks(caller: AuthenticatedUser, query: MyTasksQueryDto) {
    const orgId = caller.organizationId;
    const callerCtx = await this.tasksRepo.findCallerEmployeeContext(orgId, caller.userId);

    if (!callerCtx.employeeId) {
      return {
        items: [],
        meta: { page: query.page, limit: query.limit, total: 0, totalPages: 0 },
      };
    }

    const where: Record<string, unknown> = {
      organizationId: orgId,
      employeeId: callerCtx.employeeId,
      ...(query.status ? { status: query.status } : { status: { not: 'cancelled' } }),
      task: {
        status: 'active',
        ...(query.priority ? { priority: query.priority } : {}),
      },
    };

    const skip = (query.page - 1) * query.limit;

    const [total, assignments] = await Promise.all([
      this.prisma.taskAssignment.count({ where }),
      this.prisma.taskAssignment.findMany({
        where,
        skip,
        take: query.limit,
        orderBy: [{ task: { dueDate: 'asc' } }, { createdAt: 'desc' }],
        include: {
          task: {
            select: {
              id: true,
              title: true,
              description: true,
              priority: true,
              dueDate: true,
              assignmentType: true,
              requiresReview: true,
              department: { select: { id: true, name: true } },
              team: { select: { id: true, name: true } },
              creator: { select: { id: true, displayName: true, email: true } },
            },
          },
          submissions: {
            orderBy: { version: 'desc' },
            take: 1,
            select: {
              version: true,
              reviewStatus: true,
              reviewedAt: true,
              reviewNote: true,
              submittedAt: true,
            },
          },
        },
      }),
    ]);

    return {
      items: assignments.map((a) => {
        const latestSub = a.submissions[0] ?? null;
        return {
          assignmentId: a.id,
          status: a.status,
          startedAt: a.startedAt ? a.startedAt.toISOString() : null,
          submittedAt: a.submittedAt ? a.submittedAt.toISOString() : null,
          completedAt: a.completedAt ? a.completedAt.toISOString() : null,
          task: {
            id: a.task.id,
            title: a.task.title,
            description: a.task.description,
            priority: a.task.priority,
            dueDate: a.task.dueDate ? a.task.dueDate.toISOString().slice(0, 10) : null,
            assignmentType: a.task.assignmentType,
            requiresReview: a.task.requiresReview,
            department: a.task.department,
            team: a.task.team,
            creator: a.task.creator,
          },
          latestReview: latestSub
            ? {
                version: latestSub.version,
                reviewStatus: latestSub.reviewStatus,
                submittedAt: latestSub.submittedAt.toISOString(),
                reviewedAt: latestSub.reviewedAt ? latestSub.reviewedAt.toISOString() : null,
                reviewNote: latestSub.reviewNote,
              }
            : null,
        };
      }),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit),
      },
    };
  }

  private mapReducedBoardCard(t: {
    id: string;
    title: string;
    priority?: 'low' | 'medium' | 'high' | 'urgent';
    dueDate: Date | null;
    creator?: { id: string; displayName: string; email?: string | null } | null;
    assignments: {
      status: string;
      employee: { firstName: string; lastName: string };
    }[];
  }) {
    const activeAssignments = t.assignments.filter((a) => a.status !== 'cancelled');
    const allDone =
      activeAssignments.length > 0 && activeAssignments.every((a) => a.status === 'done');
    const anyInReview = activeAssignments.some((a) => a.status === 'in_review');
    const anyInProgress = activeAssignments.some(
      (a) => a.status === 'in_progress' || a.status === 'changes_requested',
    );
    const boardStatus = allDone
      ? 'done'
      : anyInReview
        ? 'in_review'
        : anyInProgress
          ? 'in_progress'
          : 'todo';

    return {
      id: t.id,
      title: t.title,
      priority: t.priority ?? 'medium',
      status: boardStatus,
      dueDate: t.dueDate ? t.dueDate.toISOString().slice(0, 10) : null,
      creator: t.creator ?? null,
      assignees: activeAssignments.map((a) =>
        `${a.employee.firstName} ${a.employee.lastName}`.trim(),
      ),
    };
  }

  async getDepartmentBoard(caller: AuthenticatedUser, query: DepartmentBoardQueryDto) {
    const orgId = caller.organizationId;
    const isSuperAdmin = hasPermission(caller, 'task.board.department', 'org');
    const isDeptHead =
      isDepartmentHeadRole(caller.roles) ||
      (!isSuperAdmin && hasPermission(caller, 'task.board.department', 'department'));
    // Org-wide callers are not filtered by department, so their employee context is not needed.
    const callerCtx = isSuperAdmin
      ? { employeeId: null, departmentId: null, headedDepartmentIds: [] as string[] }
      : await this.tasksRepo.findCallerEmployeeContext(orgId, caller.userId);

    let targetDepartmentId: string | undefined = query.departmentId;

    if (!isSuperAdmin) {
      const allowedDeptIds = new Set<string>(
        isDeptHead ? callerCtx.headedDepartmentIds : [],
      );
      if (callerCtx.departmentId) {
        allowedDeptIds.add(callerCtx.departmentId);
      }

      if (targetDepartmentId) {
        if (!allowedDeptIds.has(targetDepartmentId)) {
          throw new NotFoundException({
            code: 'NOT_FOUND',
            message: 'Department board not found',
          });
        }
      } else {
        targetDepartmentId =
          callerCtx.departmentId ?? callerCtx.headedDepartmentIds[0];
        if (!targetDepartmentId) {
          return [];
        }
      }
    }

    const tasks = await this.prisma.task.findMany({
      where: {
        organizationId: orgId,
        status: 'active',
        ...(targetDepartmentId ? { departmentId: targetDepartmentId } : {}),
      },
      orderBy: [{ dueDate: 'asc' }, { createdAt: 'desc' }],
      select: {
        id: true,
        title: true,
        priority: true,
        dueDate: true,
        creator: { select: { id: true, displayName: true, email: true } },
        assignments: {
          where: { status: { not: 'cancelled' } },
          select: {
            status: true,
            employee: { select: { firstName: true, lastName: true } },
          },
        },
      },
    });

    return tasks.map((t) => this.mapReducedBoardCard(t));
  }

  async getTeamBoard(caller: AuthenticatedUser, query: TeamBoardQueryDto) {
    const orgId = caller.organizationId;
    const isSuperAdmin = hasPermission(caller, 'task.board.team', 'org');
    const isDeptHead =
      isDepartmentHeadRole(caller.roles) ||
      (!isSuperAdmin && hasPermission(caller, 'task.board.team', 'department'));
    const [callerCtx, membership] = await Promise.all([
      this.tasksRepo.findCallerEmployeeContext(orgId, caller.userId),
      query.teamId
        ? null
        : this.prisma.teamMember.findFirst({
            where: {
              organizationId: orgId,
              employee: { userId: caller.userId },
              removedAt: null,
              team: { archivedAt: null },
            },
            select: { teamId: true },
          }),
    ]);

    let targetTeamId = query.teamId ?? membership?.teamId;
    if (!targetTeamId) {
      if (isSuperAdmin) {
        const firstTeam = await this.prisma.team.findFirst({
          where: { organizationId: orgId, archivedAt: null },
          select: { id: true },
        });
        targetTeamId = firstTeam?.id;
      }

      if (!targetTeamId) {
        return [];
      }
    }

    const team = await this.prisma.team.findFirst({
      where: {
        organizationId: orgId,
        id: targetTeamId,
        archivedAt: null,
      },
      select: {
        id: true,
        departmentId: true,
        members: {
          where: { removedAt: null },
          select: { employeeId: true },
        },
      },
    });

    if (!team) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Team board not found',
      });
    }

    const isMember =
      callerCtx.employeeId !== null &&
      team.members.some((m) => m.employeeId === callerCtx.employeeId);
    const isManagedHead =
      isDeptHead && callerCtx.headedDepartmentIds.includes(team.departmentId);

    if (!isSuperAdmin && !isManagedHead && !isMember) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Team board not found',
      });
    }

    const tasks = await this.prisma.task.findMany({
      where: {
        organizationId: orgId,
        status: 'active',
        teamId: team.id,
      },
      orderBy: [{ dueDate: 'asc' }, { createdAt: 'desc' }],
      select: {
        id: true,
        title: true,
        priority: true,
        dueDate: true,
        creator: { select: { id: true, displayName: true, email: true } },
        assignments: {
          where: { status: { not: 'cancelled' } },
          select: {
            status: true,
            employee: { select: { firstName: true, lastName: true } },
          },
        },
      },
    });

    return tasks.map((t) => this.mapReducedBoardCard(t));
  }
}
