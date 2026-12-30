import {
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import { hasPermission } from '../auth/permission.utils.js';
import { PrismaService } from '../database/prisma.service.js';
import { countOpenTickets } from '../tasks/project-finish.js';
import { TaskGraphService } from '../tasks/task-graph.service.js';
import { lockTaskLinks } from '../tasks/task-links.js';
import { TasksService } from '../tasks/tasks.service.js';
import { isWholeProjectInScope, type TicketScope } from '../tasks/ticket-scope.js';
import type { HandoverDto, ListHistoryQueryDto } from './dto/project-history.dto.js';
import {
  buildHistoryData,
  HISTORY_PROJECT_INCLUDE,
  HISTORY_TASK_INCLUDE,
  type HistoryData,
  type HistoryTicket,
} from './project-history.js';

type Tx = Prisma.TransactionClient;

const LIST_SELECT = {
  id: true,
  key: true,
  name: true,
  handedOverTo: true,
  handedOverAt: true,
  closedAt: true,
  ticketCount: true,
  doneCount: true,
  department: { select: { id: true, name: true } },
  closer: { select: { id: true, displayName: true } },
} satisfies Prisma.ProjectHistorySelect;

type ListRow = Prisma.ProjectHistoryGetPayload<{ select: typeof LIST_SELECT }>;

@Injectable()
export class ProjectHistoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly graphService: TaskGraphService,
    private readonly tasksService: TasksService,
  ) {}

  /** Locks the project and its tickets, so nobody can reopen one in the meantime. */
  private async lockProject(tx: Tx, organizationId: string, projectId: string, scope: TicketScope) {
    await tx.$queryRaw`
      SELECT id FROM tasks
      WHERE project_id = ${projectId}::uuid AND organization_id = ${organizationId}::uuid
      ORDER BY id
      FOR UPDATE`;
    await tx.$queryRaw`
      SELECT id FROM projects
      WHERE id = ${projectId}::uuid AND organization_id = ${organizationId}::uuid
      FOR UPDATE`;
    const project = await tx.project.findUnique({
      where: { organizationId_id: { organizationId, id: projectId } },
      include: HISTORY_PROJECT_INCLUDE,
    });
    if (!project || !isWholeProjectInScope(scope, project)) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Project not found' });
    }
    const open = await countOpenTickets(tx, organizationId, projectId);
    if (open > 0) {
      throw new ConflictException({
        code: 'PROJECT_NOT_FINISHED',
        message: `${open} ${open === 1 ? 'ticket is' : 'tickets are'} still open`,
      });
    }
    return project;
  }

  async handOver(projectId: string, dto: HandoverDto, caller: AuthenticatedUser) {
    const organizationId = caller.organizationId;
    const scope = await this.graphService.getScope(caller);

    return this.prisma.$transaction(async (tx) => {
      await this.lockProject(tx, organizationId, projectId, scope);
      const now = new Date();
      await tx.project.update({
        where: { organizationId_id: { organizationId, id: projectId } },
        data: {
          handedOverTo: dto.handedOverTo,
          handoverNote: dto.note || null,
          handedOverBy: caller.userId,
          handedOverAt: now,
        },
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          actorUserId: caller.userId,
          action: 'project.handed_over',
          entityType: 'project',
          entityId: projectId,
          metadata: { handedOverTo: dto.handedOverTo },
        },
      });
      return {
        id: projectId,
        handover: { to: dto.handedOverTo, note: dto.note || null, at: now.toISOString() },
      };
    });
  }

  /** Writes the history record, checks it, and only then deletes the working rows. */
  async moveToHistory(projectId: string, caller: AuthenticatedUser) {
    const organizationId = caller.organizationId;
    const scope = await this.graphService.getScope(caller);

    return this.prisma.$transaction(
      async (tx) => {
        await lockTaskLinks(tx, organizationId);
        const project = await this.lockProject(tx, organizationId, projectId, scope);
        if (!project.handedOverAt) {
          throw new ConflictException({
            code: 'PROJECT_NOT_FINISHED',
            message: 'Hand over the project before you delete it',
          });
        }

        const tasks = await tx.task.findMany({
          where: { organizationId, projectId },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          include: HISTORY_TASK_INCLUDE,
        });
        const data = buildHistoryData(project, tasks);
        const record = await tx.projectHistory.create({
          data: {
            organizationId,
            key: project.key,
            name: project.name,
            departmentId: project.departmentId,
            handedOverTo: project.handedOverTo!,
            handedOverAt: project.handedOverAt,
            closedBy: caller.userId,
            ticketCount: tasks.length,
            doneCount: tasks.filter((t) => t.workflowStatus === 'done').length,
            // Drops the undefined fields.
            data: JSON.parse(JSON.stringify(data)) as Prisma.InputJsonValue,
          },
          select: { id: true, ticketCount: true, doneCount: true },
        });

        const [stored] = await tx.$queryRaw<Array<{ saved: number; working: number }>>`
          SELECT jsonb_array_length(h.data->'tickets') AS saved,
            (SELECT count(*)::int FROM tasks
             WHERE project_id = ${projectId}::uuid AND organization_id = h.organization_id) AS working
          FROM project_history h
          WHERE h.id = ${record.id}::uuid`;
        if (!stored || stored.saved !== stored.working) {
          throw new InternalServerErrorException({
            code: 'INTERNAL_ERROR',
            message: 'The history record is not complete. Nothing was deleted.',
          });
        }

        await this.tasksService.deleteTasksInTransaction(
          tx,
          organizationId,
          tasks.map((t) => t.id),
        );
        await tx.project.delete({
          where: { organizationId_id: { organizationId, id: projectId } },
        });
        await tx.auditLog.create({
          data: {
            organizationId,
            actorUserId: caller.userId,
            action: 'project.closed',
            entityType: 'project',
            entityId: projectId,
            metadata: {
              key: project.key,
              historyId: record.id,
              ticketCount: record.ticketCount,
            },
          },
        });
        return { historyId: record.id, key: project.key, ticketCount: record.ticketCount };
      },
      { timeout: 45_000, maxWait: 10_000 },
    );
  }

  private assertCanRead(caller: AuthenticatedUser) {
    if (hasPermission(caller, 'task.board.org', 'org')) return;
    throw new ForbiddenException({
      code: 'FORBIDDEN',
      message: 'You do not have permission to view project history',
    });
  }

  private toListItem(row: ListRow) {
    return {
      id: row.id,
      key: row.key,
      name: row.name,
      department: row.department,
      handedOverTo: row.handedOverTo,
      handedOverAt: row.handedOverAt.toISOString(),
      closedAt: row.closedAt.toISOString(),
      closedBy: row.closer,
      ticketCount: row.ticketCount,
      doneCount: row.doneCount,
    };
  }

  async listHistory(caller: AuthenticatedUser, query: ListHistoryQueryDto) {
    this.assertCanRead(caller);
    const where = {
      organizationId: caller.organizationId,
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.projectHistory.count({ where }),
      this.prisma.projectHistory.findMany({
        where,
        orderBy: [{ closedAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        select: LIST_SELECT,
      }),
    ]);
    return {
      items: rows.map((row) => this.toListItem(row)),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit),
      },
    };
  }

  /** Private text only for people who had the ticket in scope; the rest get the board view. */
  async getHistory(historyId: string, caller: AuthenticatedUser) {
    this.assertCanRead(caller);
    const organizationId = caller.organizationId;
    const [scope, row] = await Promise.all([
      this.graphService.getScope(caller),
      this.prisma.projectHistory.findFirst({
        where: { organizationId, id: historyId },
        select: { ...LIST_SELECT, departmentId: true, data: true },
      }),
    ]);
    if (!row) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Project not found' });

    const employee = scope.employeeId
      ? await this.prisma.employee.findFirst({
          where: { organizationId, id: scope.employeeId },
          select: { employeeCode: true },
        })
      : null;
    const data = row.data as unknown as HistoryData;
    const whole = isWholeProjectInScope(scope, {
      createdBy: data.project.createdBy,
      departmentId: row.departmentId,
    });
    const inScope = (t: HistoryTicket) =>
      whole ||
      t.createdBy === caller.userId ||
      scope.headedDepartmentIds.includes(t.department.id) ||
      (t.people ?? []).some((p) => p.code === employee?.employeeCode && p.status !== 'cancelled');

    const tickets = data.tickets.map((t) => (inScope(t) ? { ...t, full: true } : boardView(t)));
    const full = tickets.some((t) => t.full);
    return {
      ...this.toListItem(row),
      phases: data.project.phases,
      ...(whole
        ? { description: data.project.description ?? null, handoverNote: data.handover.note ?? null }
        : {}),
      employees: data.employees,
      users: full ? data.users : {},
      tickets,
    };
  }
}

function boardView(ticket: HistoryTicket) {
  return {
    full: false,
    ref: ticket.ref,
    title: ticket.title,
    phase: ticket.phase,
    department: ticket.department,
    status: ticket.status,
    priority: ticket.priority,
    dueDate: ticket.dueDate,
    people: ticket.people
      ?.filter((p) => p.status !== 'cancelled')
      .map((p) => ({ code: p.code, status: p.status })),
    waitsFor: ticket.waitsFor,
  };
}
