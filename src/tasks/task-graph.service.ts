import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AssignmentStatus, Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import { hasPermission } from '../auth/permission.utils.js';
import { PrismaService } from '../database/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type {
  AddDependencyDto,
  KanbanQueryDto,
  MoveTaskDto,
  SavePositionsDto,
  TaskGraphQueryDto,
} from './dto/task-graph.dto.js';
import { cancelHandover, checkProjectFinished } from './project-finish.js';
import { assertNoTaskLoop, lockTaskLinks } from './task-links.js';
import { computePercentDone } from './task-percent.util.js';
import { TasksRepository } from './tasks.repository.js';
import {
  buildTicketScope,
  isTicketInScope,
  isTicketVisible,
  isWholeProjectInScope,
  PROJECT_SCOPE_SELECT,
  ticketScopeWhere,
  ticketVisibleWhere,
  type TicketScope,
} from './ticket-scope.js';

type Tx = Prisma.TransactionClient;

const KANBAN_STATUSES = ['todo', 'in_progress', 'in_review', 'changes_requested', 'done'] as const;

/** Only what everyone may see. Never add description, comments or submissions here (FSD section 1). */
const CARD_SELECT = {
  id: true,
  ref: true,
  title: true,
  priority: true,
  workflowStatus: true,
  dueDate: true,
  createdBy: true,
  departmentId: true,
  projectId: true,
  phaseId: true,
  department: { select: { id: true, name: true } },
  project: { select: PROJECT_SCOPE_SELECT },
  subTasks: { select: { status: true } },
  assignments: {
    where: { status: { not: 'cancelled' } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      employeeId: true,
      status: true,
      employee: { select: { id: true, employeeCode: true, firstName: true, lastName: true } },
    },
  },
} satisfies Prisma.TaskSelect;

type CardRow = Prisma.TaskGetPayload<{ select: typeof CARD_SELECT }>;

function notFound(message = 'Task not found') {
  return new NotFoundException({ code: 'NOT_FOUND', message });
}

function isFinished(task: { status: string; workflowStatus: string }): boolean {
  return task.status === 'cancelled' || task.workflowStatus === 'done';
}

@Injectable()
export class TaskGraphService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tasksRepo: TasksRepository,
  ) {}

  async getScope(caller: AuthenticatedUser): Promise<TicketScope> {
    return buildTicketScope(
      caller,
      await this.tasksRepo.findCallerEmployeeContext(caller.organizationId, caller.userId),
    );
  }

  private toCard(row: CardRow, scope: TicketScope) {
    return {
      id: row.id,
      ref: row.ref,
      title: row.title,
      priority: row.priority,
      status: row.workflowStatus,
      percentDone: computePercentDone(row.workflowStatus, row.subTasks),
      dueDate: row.dueDate ? row.dueDate.toISOString().slice(0, 10) : null,
      projectId: row.projectId,
      phaseId: row.phaseId,
      department: row.department,
      assignees: row.assignments.map((a) => ({
        id: a.employee.id,
        employeeCode: a.employee.employeeCode,
        fullName: `${a.employee.firstName} ${a.employee.lastName}`.trim(),
      })),
      canView: isTicketVisible(scope, row),
      canEdit: isTicketInScope(scope, row),
    };
  }

  /** Everything the board draws. Every role sees every ticket, in the reduced view. */
  async getGraph(caller: AuthenticatedUser, query: TaskGraphQueryDto) {
    if (!hasPermission(caller, 'task.board.org', 'org')) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'You do not have permission to view the task board',
      });
    }
    const organizationId = caller.organizationId;
    const taskWhere: Prisma.TaskWhereInput = {
      organizationId,
      status: 'active',
      ...(query.projectId ? { projectId: query.projectId } : {}),
      ...(query.departmentId
        ? {
            OR: [
              { departmentId: query.departmentId },
              { project: { is: { departmentId: query.departmentId } } },
            ],
          }
        : {}),
    };

    const [scope, tasks, projects] = await Promise.all([
      this.getScope(caller),
      this.prisma.task.findMany({
        where: taskWhere,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { ...CARD_SELECT, boardPosition: { select: { dx: true, dy: true } } },
      }),
      this.prisma.project.findMany({
        where: {
          organizationId,
          ...(query.projectId ? { id: query.projectId } : {}),
          ...(query.departmentId
            ? {
                OR: [
                  { departmentId: query.departmentId },
                  { tasks: { some: { departmentId: query.departmentId, status: 'active' } } },
                ],
              }
            : {}),
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          key: true,
          name: true,
          departmentId: true,
          createdBy: true,
          handedOverAt: true,
          department: { select: { id: true, name: true } },
          phases: { orderBy: { position: 'asc' }, select: { id: true, name: true } },
        },
      }),
    ]);

    const shown = new Set(tasks.map((t) => t.id));
    const links = await this.prisma.taskDependency.findMany({
      where: { organizationId, blocked: { is: taskWhere }, blocker: { is: taskWhere } },
      select: { blockerTaskId: true, blockedTaskId: true },
    });

    return {
      projects: projects.map((p) => ({
        id: p.id,
        key: p.key,
        name: p.name,
        department: p.department,
        phases: p.phases,
        handedOverAt: p.handedOverAt?.toISOString() ?? null,
        canEdit: isWholeProjectInScope(scope, p),
      })),
      tickets: tasks.map((t) => ({ ...this.toCard(t, scope), position: t.boardPosition })),
      links: links
        .filter((l) => shown.has(l.blockerTaskId) && shown.has(l.blockedTaskId))
        .map((l) => ({ blockerId: l.blockerTaskId, blockedId: l.blockedTaskId })),
    };
  }

  /** The tickets of the caller's department and the rest of their scope, newest change first. */
  async getKanban(caller: AuthenticatedUser, query: KanbanQueryDto) {
    if (!hasPermission(caller, 'task.read')) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'You do not have permission to view tasks',
      });
    }
    const scope = await this.getScope(caller);
    const base: Prisma.TaskWhereInput = {
      organizationId: caller.organizationId,
      status: 'active',
      ...(query.projectId ? { projectId: query.projectId } : {}),
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
      AND: [
        ticketVisibleWhere(scope),
        ...(query.mine === 'true'
          ? [
              {
                assignments: {
                  // A caller without an employee profile has no tickets of their own.
                  some: {
                    employee: { userId: caller.userId },
                    status: { not: 'cancelled' as const },
                  },
                },
              },
            ]
          : []),
      ],
    };

    const columns = await Promise.all(
      KANBAN_STATUSES.map(async (status) => {
        const where = { ...base, workflowStatus: status };
        const [total, rows] = await Promise.all([
          this.prisma.task.count({ where }),
          this.prisma.task.findMany({
            where,
            orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
            take: query.limit,
            select: {
              ...CARD_SELECT,
              waitsFor: {
                where: {
                  blocker: { is: { status: 'active', workflowStatus: { not: 'done' } } },
                },
                select: { blocker: { select: { id: true, ref: true, title: true } } },
              },
            },
          }),
        ]);
        return {
          status,
          total,
          tickets: rows.map((row) => ({
            ...this.toCard(row, scope),
            waitingFor: row.waitsFor.map((w) => w.blocker),
          })),
        };
      }),
    );
    return { columns };
  }

  /** Loads and locks a ticket the caller may change. Out of scope answers 404. */
  private async lockTicket(tx: Tx, scope: TicketScope, organizationId: string, taskId: string) {
    await tx.$queryRaw`
      SELECT id FROM tasks
      WHERE id = ${taskId}::uuid AND organization_id = ${organizationId}::uuid
      FOR UPDATE`;
    const task = await tx.task.findUnique({
      where: { organizationId_id: { organizationId, id: taskId } },
      include: {
        project: { select: { ...PROJECT_SCOPE_SELECT, id: true, handedOverAt: true } },
        assignments: {
          where: { status: { not: 'cancelled' } },
          select: {
            id: true,
            employeeId: true,
            status: true,
            employee: { select: { userId: true } },
          },
        },
      },
    });
    if (!task || !isTicketInScope(scope, task)) throw notFound();
    if (task.status === 'cancelled') {
      throw new ConflictException({
        code: 'INVALID_TASK_TRANSITION',
        message: 'A cancelled task cannot be changed',
      });
    }
    return task;
  }

  /** Any status to any other, forward or back. Every move is logged with who did it (FSD 2.8). */
  async moveTask(taskId: string, dto: MoveTaskDto, caller: AuthenticatedUser) {
    const organizationId = caller.organizationId;
    const scope = await this.getScope(caller);

    return this.prisma.$transaction(async (tx) => {
      const task = await this.lockTicket(tx, scope, organizationId, taskId);
      const now = new Date();
      const changed = task.assignments.filter((a) => a.status !== dto.status);
      await moveAssignments(tx, {
        organizationId,
        actorUserId: caller.userId,
        assignments: task.assignments,
        status: dto.status,
        note: dto.note,
        now,
      });

      if (task.assignments.length === 0 && task.workflowStatus !== dto.status) {
        await tx.taskStatusEvent.create({
          data: {
            organizationId,
            taskId,
            fromStatus: task.workflowStatus,
            toStatus: dto.status,
            actorUserId: caller.userId,
          },
        });
      }

      if (task.workflowStatus !== dto.status) {
        await tx.task.update({
          where: { organizationId_id: { organizationId, id: taskId } },
          data: { workflowStatus: dto.status },
        });
      }

      if (dto.status !== 'done' && task.project?.handedOverAt) {
        await cancelHandover(tx, organizationId, task.project.id);
      }

      const waitingFor = (
        await tx.taskDependency.findMany({
          where: { organizationId, blockedTaskId: taskId },
          select: {
            blocker: {
              select: { id: true, ref: true, title: true, status: true, workflowStatus: true },
            },
          },
        })
      )
        .filter((d) => !isFinished(d.blocker))
        .map(({ blocker }) => ({ id: blocker.id, ref: blocker.ref, title: blocker.title }));

      if (changed.length > 0 || task.workflowStatus !== dto.status) {
        await NotificationsService.emitNotifications(tx, {
          organizationId,
          excludeUserId: caller.userId,
          events: [
            ...new Set([task.createdBy, ...task.assignments.map((a) => a.employee.userId)]),
          ].map((userId) => ({
            userId,
            type: 'task.status.changed',
            title: `${task.title} moved to ${dto.status.replace('_', ' ')}`,
            body: dto.note || null,
            payload: { taskId, status: dto.status, href: `/tasks?taskId=${taskId}` },
            dedupeKey: `task.status.changed:${taskId}:${dto.status}:${now.getTime()}`,
          })),
        });
      }

      const projectFinished =
        dto.status === 'done'
          ? await checkProjectFinished(tx, organizationId, scope, task.project?.id)
          : null;
      return { id: taskId, status: dto.status, waitingFor, projectFinished };
    });
  }

  /** Takes one person off a ticket. Their past work on it stays. */
  async removeAssignee(taskId: string, employeeId: string, caller: AuthenticatedUser) {
    const organizationId = caller.organizationId;
    const scope = await this.getScope(caller);

    return this.prisma.$transaction(async (tx) => {
      const task = await this.lockTicket(tx, scope, organizationId, taskId);
      const assignment = task.assignments.find((a) => a.employeeId === employeeId);
      if (!assignment) throw notFound('This person is not on the task');

      await tx.taskAssignment.update({
        where: { organizationId_id: { organizationId, id: assignment.id } },
        data: { status: 'cancelled' },
      });
      await tx.taskStatusEvent.create({
        data: {
          organizationId,
          assignmentId: assignment.id,
          fromStatus: assignment.status,
          toStatus: 'cancelled',
          actorUserId: caller.userId,
        },
      });
      if (task.assignments.length === 1 && task.assignmentType !== 'team') {
        await tx.task.update({
          where: { organizationId_id: { organizationId, id: taskId } },
          data: { assignmentType: 'unassigned' },
        });
      }
      await NotificationsService.emitNotifications(tx, {
        organizationId,
        excludeUserId: caller.userId,
        events: [
          {
            userId: assignment.employee.userId,
            type: 'task.unassigned',
            title: `You were taken off a task: ${task.title}`,
            payload: { taskId },
            dedupeKey: `task.unassigned:${assignment.id}:${Date.now()}`,
          },
        ],
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          actorUserId: caller.userId,
          action: 'task.unassigned',
          entityType: 'task',
          entityId: taskId,
          metadata: { employeeId, assignmentId: assignment.id },
        },
      });
      return { id: taskId, removedEmployeeId: employeeId };
    });
  }

  /** The blocker must finish first. Only the waiting ticket has to be in scope. */
  async addDependency(taskId: string, dto: AddDependencyDto, caller: AuthenticatedUser) {
    const organizationId = caller.organizationId;
    const scope = await this.getScope(caller);

    return this.prisma.$transaction(async (tx) => {
      await lockTaskLinks(tx, organizationId);
      await this.lockTicket(tx, scope, organizationId, taskId);
      const blocker = await tx.task.findUnique({
        where: { organizationId_id: { organizationId, id: dto.blockerId } },
        select: { id: true, status: true },
      });
      if (!blocker) throw notFound('The ticket to wait for was not found');
      if (blocker.status === 'cancelled') {
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'A ticket cannot wait for a cancelled one',
        });
      }

      const key = { blockerTaskId: dto.blockerId, blockedTaskId: taskId };
      if (await tx.taskDependency.findUnique({ where: { blockerTaskId_blockedTaskId: key } })) {
        throw new ConflictException({
          code: 'DUPLICATE_RESOURCE',
          message: 'These tickets are already linked',
        });
      }
      await assertNoTaskLoop(tx, organizationId, dto.blockerId, taskId);
      await tx.taskDependency.create({
        data: { organizationId, ...key, createdBy: caller.userId },
      });
      return { blockerId: dto.blockerId, blockedId: taskId };
    });
  }

  async removeDependency(taskId: string, blockerId: string, caller: AuthenticatedUser) {
    const organizationId = caller.organizationId;
    const scope = await this.getScope(caller);

    return this.prisma.$transaction(async (tx) => {
      await this.lockTicket(tx, scope, organizationId, taskId);
      const { count } = await tx.taskDependency.deleteMany({
        where: { organizationId, blockerTaskId: blockerId, blockedTaskId: taskId },
      });
      if (count === 0) throw notFound('Link not found');
      return { blockerId, blockedId: taskId };
    });
  }

  /** Card places are shared by everyone. A null offset clears one. */
  async savePositions(dto: SavePositionsDto, caller: AuthenticatedUser) {
    const organizationId = caller.organizationId;
    const scope = await this.getScope(caller);
    const ids = dto.positions.map((p) => p.taskId);

    return this.prisma.$transaction(async (tx) => {
      const allowed = await tx.task.count({
        where: { organizationId, id: { in: ids }, AND: [ticketScopeWhere(scope)] },
      });
      if (allowed !== ids.length) throw notFound();

      const moved = dto.positions.flatMap((p) =>
        p.offset
          ? [{ organizationId, taskId: p.taskId, ...p.offset, updatedBy: caller.userId }]
          : [],
      );
      await tx.taskBoardPosition.deleteMany({ where: { organizationId, taskId: { in: ids } } });
      if (moved.length > 0) {
        // Two people can save the same card at once; the first one wins instead of failing.
        await tx.taskBoardPosition.createMany({ data: moved, skipDuplicates: true });
      }
      return { saved: moved.length, cleared: ids.length - moved.length };
    });
  }
}

/** Sets people's parts to one status, logs each change and closes their pending submissions. */
export async function moveAssignments(
  tx: Tx,
  move: {
    organizationId: string;
    actorUserId: string;
    assignments: ReadonlyArray<{ id: string; status: AssignmentStatus }>;
    status: MoveTaskDto['status'];
    note?: string;
    now: Date;
  },
): Promise<void> {
  const { organizationId, actorUserId, assignments, status, now } = move;
  const changed = assignments.filter((a) => a.status !== status);
  if (changed.length > 0) {
    const where = { organizationId, id: { in: changed.map((a) => a.id) } };
    await tx.taskAssignment.updateMany({
      where,
      data: { status, completedAt: status === 'done' ? now : null },
    });
    if (status === 'in_progress') {
      await tx.taskAssignment.updateMany({
        where: { ...where, startedAt: null },
        data: { startedAt: now },
      });
    }
    if (status === 'in_review') {
      await tx.taskAssignment.updateMany({
        where: { ...where, submittedAt: null },
        data: { submittedAt: now },
      });
    }
    await tx.taskStatusEvent.createMany({
      data: changed.map((a) => ({
        organizationId,
        assignmentId: a.id,
        fromStatus: a.status,
        toStatus: status,
        actorUserId,
      })),
    });
  }

  if (assignments.length > 0 && (status === 'done' || status === 'changes_requested')) {
    const pending = {
      organizationId,
      assignmentId: { in: assignments.map((a) => a.id) },
      reviewStatus: 'pending' as const,
    };
    const result = {
      reviewStatus: status === 'done' ? ('approved' as const) : ('changes_requested' as const),
      reviewedAt: now,
      reviewNote: move.note || null,
    };
    await tx.taskSubmission.updateMany({
      where: { ...pending, submittedBy: { not: actorUserId } },
      data: { ...result, reviewedBy: actorUserId },
    });
    // Nobody is recorded as the reviewer of their own submission.
    await tx.taskSubmission.updateMany({ where: pending, data: result });
  }
}
