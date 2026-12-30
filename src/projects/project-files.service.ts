import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { AssignmentStatus, Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import { getGrantedScope } from '../auth/permission.utils.js';
import { PrismaService } from '../database/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { cancelHandover, checkProjectFinished } from '../tasks/project-finish.js';
import { moveAssignments, TaskGraphService } from '../tasks/task-graph.service.js';
import { lockTaskLinks } from '../tasks/task-links.js';
import { TasksService } from '../tasks/tasks.service.js';
import {
  isWholeProjectInScope,
  PROJECT_SCOPE_SELECT,
  ticketScopeWhere,
  type TicketScope,
} from '../tasks/ticket-scope.js';
import {
  buildInstructions,
  findLoop,
  parseProjectFile,
  revisionOf,
  type FileProblem,
  type FileProject,
  type FileTicket,
} from './project-file.js';

type Tx = Prisma.TransactionClient;
type MoveStatus = NonNullable<FileTicket['status']>;

/** A 500-ticket file is a few dozen statements; the default of 5 seconds can be too short. */
const TRANSACTION = { timeout: 45_000, maxWait: 10_000 };

const TICKET_INCLUDE = {
  phase: { select: { name: true } },
  department: { select: { name: true } },
  assignments: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      employeeId: true,
      status: true,
      employee: { select: { employeeCode: true, userId: true } },
      _count: { select: { submissions: true } },
    },
  },
  subTasks: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  // Links to tickets without a ref, or to cancelled ones, cannot be written in a file.
  waitsFor: {
    where: { blocker: { is: { status: 'active', ref: { not: null } } } },
    orderBy: [{ createdAt: 'asc' }, { blockerTaskId: 'asc' }],
    select: { blockerTaskId: true, blocker: { select: { ref: true } } },
  },
} satisfies Prisma.TaskInclude;

type TicketRow = Prisma.TaskGetPayload<{ include: typeof TICKET_INCLUDE }>;

interface ProjectRow {
  id: string;
  key: string;
  name: string;
  description: string | null;
  createdBy: string;
  departmentId: string;
  department: { name: string };
  phases: Array<{ id: string; name: string }>;
}

interface Person {
  id: string;
  userId: string;
  active: boolean;
}

interface Lookups {
  departments: Map<string, { id: string; name: string }>;
  people: Map<string, Person>;
}

interface ResolvedTicket {
  file: FileTicket;
  departmentId: string;
  people: Person[];
  /** Ids of tickets to wait for: existing ones, or new ones from this file. */
  blockerIds: string[];
}

const activeOf = (ticket: TicketRow) => ticket.assignments.filter((a) => a.status !== 'cancelled');
const isoDate = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : undefined);
const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && new Set([...a, ...b]).size === a.length;

function toFileTicket(ticket: TicketRow, projectDepartmentId: string) {
  return {
    ref: ticket.ref!,
    title: ticket.title,
    phase: ticket.phase!.name,
    description: ticket.description ?? undefined,
    department:
      ticket.departmentId === projectDepartmentId ? undefined : ticket.department.name,
    status: ticket.workflowStatus,
    assignees: activeOf(ticket).map((a) => a.employee.employeeCode),
    priority: ticket.priority,
    dueDate: isoDate(ticket.dueDate),
    requiresReview: ticket.requiresReview,
    dependsOn: ticket.waitsFor.map((d) => d.blocker.ref!),
    checklist: ticket.subTasks.map((s) => ({
      title: s.title,
      description: s.description ?? undefined,
      done: s.status === 'COMPLETED',
    })),
  };
}

function invalid(problems: FileProblem[]) {
  return new BadRequestException({
    code: 'VALIDATION_ERROR',
    message:
      problems.length === 1
        ? 'The file has 1 problem. Nothing was saved.'
        : `The file has ${problems.length} problems. Nothing was saved.`,
    details: problems,
  });
}

@Injectable()
export class ProjectFilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly graphService: TaskGraphService,
    private readonly tasksService: TasksService,
  ) {}

  private canCreateIn(caller: AuthenticatedUser, scope: TicketScope, departmentId: string) {
    const granted = getGrantedScope(caller, 'project.create');
    if (!granted) return false;
    return (
      granted === 'org' ||
      scope.departmentId === departmentId ||
      scope.headedDepartmentIds.includes(departmentId)
    );
  }

  private noCreatePermission() {
    return new ForbiddenException({
      code: 'FORBIDDEN',
      message: 'You can only create projects in your own department',
    });
  }

  /** The text a person gives to their agent, with the names and codes it may use. */
  async getTemplate(departmentId: string, caller: AuthenticatedUser) {
    const organizationId = caller.organizationId;
    const scope = await this.graphService.getScope(caller);
    if (!this.canCreateIn(caller, scope, departmentId)) throw this.noCreatePermission();

    const [departments, people, projects, history] = await Promise.all([
      this.prisma.department.findMany({
        where: { organizationId, archivedAt: null },
        orderBy: { name: 'asc' },
        select: { id: true, name: true },
      }),
      this.prisma.employee.findMany({
        where: { organizationId, employmentStatus: 'active' },
        orderBy: { employeeCode: 'asc' },
        select: { employeeCode: true, firstName: true, lastName: true },
      }),
      this.prisma.project.findMany({ where: { organizationId }, select: { key: true } }),
      this.prisma.projectHistory.findMany({ where: { organizationId }, select: { key: true } }),
    ]);
    const department = departments.find((d) => d.id === departmentId);
    if (!department) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Department not found' });
    }
    return {
      department,
      instructions: buildInstructions({
        department: department.name,
        departments: departments.map((d) => d.name),
        people: people.map((p) => ({
          code: p.employeeCode,
          name: `${p.firstName} ${p.lastName}`.trim(),
        })),
        usedKeys: [...projects, ...history].map((p) => p.key).sort(),
      }),
    };
  }

  private async loadTickets(
    tx: Tx,
    organizationId: string,
    projectId: string,
    scope: TicketScope,
  ): Promise<TicketRow[]> {
    return tx.task.findMany({
      where: { organizationId, projectId, status: 'active', AND: [ticketScopeWhere(scope)] },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: TICKET_INCLUDE,
    });
  }

  private toFile(project: ProjectRow, tickets: TicketRow[]) {
    const content = {
      project: {
        key: project.key,
        name: project.name,
        description: project.description ?? undefined,
        department: project.department.name,
        phases: project.phases.map((p) => p.name),
      },
      tickets: tickets.map((t) => toFileTicket(t, project.departmentId)),
    };
    return {
      schemaVersion: '1.0' as const,
      project: { ...content.project, revision: revisionOf(content) },
      tickets: content.tickets,
    };
  }

  private async loadProject(
    tx: Tx,
    organizationId: string,
    projectId: string,
  ): Promise<ProjectRow | null> {
    return tx.project.findUnique({
      where: { organizationId_id: { organizationId, id: projectId } },
      select: {
        ...PROJECT_SCOPE_SELECT,
        id: true,
        key: true,
        name: true,
        description: true,
        department: { select: { name: true } },
        phases: { orderBy: { position: 'asc' }, select: { id: true, name: true } },
      },
    });
  }

  private projectNotFound() {
    return new NotFoundException({ code: 'NOT_FOUND', message: 'Project not found' });
  }

  /** The project's tickets the caller may change, as a file. */
  async exportProject(projectId: string, caller: AuthenticatedUser) {
    const organizationId = caller.organizationId;
    const scope = await this.graphService.getScope(caller);
    const project = await this.loadProject(this.prisma, organizationId, projectId);
    if (!project) throw this.projectNotFound();
    const tickets = await this.loadTickets(this.prisma, organizationId, projectId, scope);
    if (tickets.length === 0 && !isWholeProjectInScope(scope, project)) {
      throw this.projectNotFound();
    }
    return this.toFile(project, tickets);
  }

  private async loadLookups(tx: Tx, organizationId: string): Promise<Lookups> {
    const departments = await tx.department.findMany({
      where: { organizationId, archivedAt: null },
      select: { id: true, name: true },
    });
    const employees = await tx.employee.findMany({
      where: { organizationId },
      select: { id: true, userId: true, employeeCode: true, employmentStatus: true },
    });
    return {
      departments: new Map(departments.map((d) => [d.name.toLowerCase(), d])),
      people: new Map(
        employees.map((e) => [
          e.employeeCode,
          { id: e.id, userId: e.userId, active: e.employmentStatus === 'active' },
        ]),
      ),
    };
  }

  /** Checks names, codes and links against the database. Adds every problem it finds. */
  private async resolveTickets(
    tx: Tx,
    organizationId: string,
    project: FileProject,
    departmentId: string,
    tickets: Array<{ index: number; ticket: FileTicket }>,
    current: Map<string, TicketRow>,
    lookups: Lookups,
    problems: FileProblem[],
  ) {
    const ids = new Map(tickets.map(({ ticket: t }) => [t.ref, current.get(t.ref)?.id ?? randomUUID()]));
    const outside = [
      ...new Set(tickets.flatMap(({ ticket: t }) => t.dependsOn).filter((ref) => !ids.has(ref))),
    ];
    const known = await tx.task.findMany({
      where: { organizationId, ref: { in: [...ids.keys(), ...outside] } },
      select: { id: true, ref: true, status: true },
    });
    const byRef = new Map(known.map((t) => [t.ref!, t]));
    const deleted = new Set([...current.keys()].filter((ref) => !ids.has(ref)));
    const missing = outside.filter((ref) => !byRef.has(ref));
    // A link to a ticket that is already in history counts as finished (FSD 2.13).
    const inHistory = new Set(
      missing.length === 0
        ? []
        : (
            await tx.$queryRaw<Array<{ ref: string }>>`
              SELECT t->>'ref' AS ref
              FROM project_history h, jsonb_array_elements(h.data->'tickets') t
              WHERE h.organization_id = ${organizationId}::uuid
                AND t->>'ref' = ANY(${missing}::text[])`
          ).map((row) => row.ref),
    );

    const phases = new Set(project.phases);
    const resolved: ResolvedTicket[] = [];
    for (const { index, ticket } of tickets) {
      const add = (field: string, message: string) =>
        problems.push({ field: `tickets.${index}.${field}`, message: `${ticket.ref}: ${message}` });
      const existing = current.get(ticket.ref);

      if (!ticket.ref.startsWith(`${project.key}-`)) add('ref', `must start with ${project.key}-`);
      if (!existing && byRef.has(ticket.ref)) {
        add(
          'ref',
          byRef.get(ticket.ref)!.status === 'cancelled'
            ? 'belongs to a cancelled ticket; use a new ref'
            : 'belongs to a ticket outside your scope',
        );
      }
      if (!phases.has(ticket.phase)) add('phase', `"${ticket.phase}" is not in project.phases`);

      const department = ticket.department
        ? lookups.departments.get(ticket.department.toLowerCase())
        : { id: departmentId };
      if (!department) add('department', `there is no department "${ticket.department}"`);

      const already = new Set(
        existing ? activeOf(existing).map((a) => a.employee.employeeCode) : [],
      );
      const people = ticket.assignees.flatMap((code) => {
        const person = lookups.people.get(code);
        if (!person) add('assignees', `there is no employee ${code}`);
        else if (!person.active && !already.has(code)) add('assignees', `${code} is not active`);
        return person ? [person] : [];
      });

      if (
        existing &&
        existing.requiresReview !== ticket.requiresReview &&
        existing.assignments.some((a) => a._count.submissions > 0)
      ) {
        add('requiresReview', 'cannot be changed after work was submitted');
      }

      const blockerIds = ticket.dependsOn.flatMap((ref) => {
        const other = byRef.get(ref);
        if (ref === ticket.ref) add('dependsOn', 'cannot wait for itself');
        else if (ids.has(ref)) return [ids.get(ref)!];
        else if (deleted.has(ref)) add('dependsOn', `${ref} is not in the file, so it is deleted`);
        else if (other && other.status !== 'cancelled') return [other.id];
        else if (!inHistory.has(ref)) add('dependsOn', `there is no open ticket ${ref}`);
        return [];
      });
      resolved.push({ file: ticket, departmentId: department?.id ?? '', people, blockerIds });
    }

    if (problems.length === 0) await this.checkLoops(tx, organizationId, ids, resolved, problems);
    return { ids, resolved };
  }

  private async checkLoops(
    tx: Tx,
    organizationId: string,
    ids: Map<string, string>,
    resolved: ResolvedTicket[],
    problems: FileProblem[],
  ) {
    const links = await tx.taskDependency.findMany({
      where: { organizationId },
      select: {
        blockerTaskId: true,
        blockedTaskId: true,
        blocker: { select: { ref: true, status: true } },
      },
    });
    const inFile = new Set(ids.values());
    const waitsFor = new Map<string, string[]>();
    const add = (blocked: string, blocker: string) =>
      waitsFor.set(blocked, [...(waitsFor.get(blocked) ?? []), blocker]);
    for (const link of links) {
      // The file replaces the links of its own tickets, except the ones it cannot name.
      const kept = link.blocker.ref === null || link.blocker.status === 'cancelled';
      if (!inFile.has(link.blockedTaskId) || kept) add(link.blockedTaskId, link.blockerTaskId);
    }
    for (const t of resolved) for (const id of t.blockerIds) add(ids.get(t.file.ref)!, id);

    const loop = findLoop(waitsFor);
    if (!loop) return;
    const names = new Map([...ids].map(([ref, id]) => [id, ref]));
    const others = await tx.task.findMany({
      where: { organizationId, id: { in: loop.filter((id) => !names.has(id)) } },
      select: { id: true, ref: true, title: true },
    });
    for (const o of others) names.set(o.id, o.ref ?? o.title);
    problems.push({
      field: 'tickets',
      message: `These tickets wait for each other in a loop: ${loop.map((id) => names.get(id)).join(' > ')}`,
    });
  }

  /** Creates a project from a file. A dry run checks everything and saves nothing. */
  async importProject(
    input: unknown,
    caller: AuthenticatedUser,
    options: { dryRun: boolean; idempotencyKey?: string },
  ) {
    const organizationId = caller.organizationId;
    const key = options.dryRun ? undefined : options.idempotencyKey;
    const requestHash = createHash('sha256').update(JSON.stringify(input) ?? '').digest('hex');
    const scope = await this.graphService.getScope(caller);
    const { project, tickets, problems } = parseProjectFile(input);

    return this.prisma.$transaction(async (tx) => {
      await lockTaskLinks(tx, organizationId);

      const keyWhere = key
        ? { organizationId_userId_key: { organizationId, userId: caller.userId, key } }
        : null;
      if (keyWhere) {
        const earlier = await tx.idempotencyKey.findUnique({ where: keyWhere });
        if (earlier && earlier.expiresAt > new Date()) {
          if (earlier.requestHash !== requestHash) {
            throw new UnprocessableEntityException({
              code: 'IDEMPOTENCY_KEY_REUSED',
              message: 'Idempotency-Key reused with a different request payload',
            });
          }
          if (earlier.responseBody) return earlier.responseBody;
        }
      }

      if (!project) throw invalid(problems);
      const lookups = await this.loadLookups(tx, organizationId);
      const department = lookups.departments.get(project.department.toLowerCase());
      if (!department) {
        problems.push({
          field: 'project.department',
          message: `There is no department "${project.department}"`,
        });
      } else if (!this.canCreateIn(caller, scope, department.id)) {
        throw this.noCreatePermission();
      }
      const where = { organizationId, key: project.key };
      if ((await tx.project.count({ where })) + (await tx.projectHistory.count({ where })) > 0) {
        problems.push({
          field: 'project.key',
          message: `The key ${project.key} is already used. Choose a new one.`,
        });
      }
      const { ids, resolved } = await this.resolveTickets(
        tx,
        organizationId,
        project,
        department?.id ?? '',
        tickets,
        new Map(),
        lookups,
        problems,
      );
      if (problems.length > 0) throw invalid(problems);

      const result = {
        projectId: null as string | null,
        key: project.key,
        name: project.name,
        created: resolved.map((t) => ({ ref: t.file.ref, title: t.file.title })),
      };
      if (options.dryRun) return result;

      const created = await tx.project.create({
        data: {
          organizationId,
          departmentId: department!.id,
          key: project.key,
          name: project.name,
          description: project.description || null,
          createdBy: caller.userId,
        },
      });
      result.projectId = created.id;
      const phases = await tx.projectPhase.createManyAndReturn({
        data: project.phases.map((name, position) => ({
          organizationId,
          projectId: created.id,
          name,
          position,
        })),
      });
      const added = await this.createTickets(tx, caller, created.id, ids, phases, resolved);
      await this.createLinks(tx, caller, ids, resolved);
      await this.notifyAdded(tx, caller, project, added);
      await tx.auditLog.create({
        data: {
          organizationId,
          actorUserId: caller.userId,
          action: 'project.imported',
          entityType: 'project',
          entityId: created.id,
          metadata: { key: project.key, ticketCount: resolved.length },
        },
      });
      if (keyWhere) {
        const saved = {
          requestHash,
          responseStatus: 201,
          responseBody: result,
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        };
        await tx.idempotencyKey.upsert({
          where: keyWhere,
          update: saved,
          create: { organizationId, userId: caller.userId, key: key!, ...saved },
        });
      }
      return result;
    }, TRANSACTION);
  }

  /**
   * The file becomes the full truth for the caller's tickets in this project: the same ref
   * updates, a new ref creates, a missing ref is deleted. A dry run returns the preview.
   */
  async replaceTickets(
    projectId: string,
    input: unknown,
    caller: AuthenticatedUser,
    options: { dryRun: boolean; force: boolean },
  ) {
    const organizationId = caller.organizationId;
    const scope = await this.graphService.getScope(caller);
    const { project: file, tickets, problems } = parseProjectFile(input);

    return this.prisma.$transaction(async (tx) => {
      await lockTaskLinks(tx, organizationId);
      await tx.$queryRaw`
        SELECT id FROM tasks
        WHERE project_id = ${projectId}::uuid AND organization_id = ${organizationId}::uuid
        ORDER BY id
        FOR UPDATE`;
      await tx.$queryRaw`
        SELECT id FROM projects
        WHERE id = ${projectId}::uuid AND organization_id = ${organizationId}::uuid
        FOR UPDATE`;
      const project = await this.loadProject(tx, organizationId, projectId);
      if (!project) throw this.projectNotFound();
      const rows = await this.loadTickets(tx, organizationId, projectId, scope);
      const whole = isWholeProjectInScope(scope, project);
      if (rows.length === 0 && !whole) throw this.projectNotFound();
      if (!file) throw invalid(problems);

      const now = this.toFile(project, rows);
      const projectChanged = file.revision !== now.project.revision;

      const projectChanges = [
        ...(file.name !== project.name ? ['name'] : []),
        ...((file.description || null) !== project.description ? ['description'] : []),
        ...(file.phases.join('\n') !== now.project.phases.join('\n') ? ['phases'] : []),
      ];
      if (file.key !== project.key) {
        problems.push({ field: 'project.key', message: `The key must stay ${project.key}` });
      }
      if (file.department.toLowerCase() !== project.department.name.toLowerCase()) {
        problems.push({
          field: 'project.department',
          message: `The department must stay ${project.department.name}`,
        });
      }
      if (!whole) {
        for (const field of projectChanges) {
          problems.push({
            field: `project.${field}`,
            message: `Only the project's creator, its department head or a Super Admin can change the ${field}`,
          });
        }
      }

      const removedPhases = project.phases.filter((p) => !file.phases.includes(p.name));
      if (removedPhases.length > 0) {
        const cancelled = await tx.task.findFirst({
          where: {
            organizationId,
            phaseId: { in: removedPhases.map((p) => p.id) },
            status: 'cancelled',
          },
          select: { ref: true, phase: { select: { name: true } } },
        });
        if (cancelled) {
          problems.push({
            field: 'project.phases',
            message: `"${cancelled.phase!.name}" still has the cancelled ticket ${cancelled.ref}, so it must stay`,
          });
        }
      }

      const current = new Map(rows.map((t) => [t.ref!, t]));
      const lookups = await this.loadLookups(tx, organizationId);
      const { ids, resolved } = await this.resolveTickets(
        tx,
        organizationId,
        file,
        project.departmentId,
        tickets,
        current,
        lookups,
        problems,
      );
      if (problems.length > 0) throw invalid(problems);

      const added = resolved.filter((t) => !current.has(t.file.ref));
      const changed = resolved.flatMap((next) => {
        const row = current.get(next.file.ref);
        const fields = row ? changedFields(row, next) : [];
        return row && fields.length > 0 ? [{ row, next, fields }] : [];
      });
      const deleted = rows.filter((t) => !ids.has(t.ref!));
      const deletedIds = deleted.map((t) => t.id);
      const lostLinks = await tx.taskDependency.findMany({
        where: {
          organizationId,
          blockerTaskId: { in: deletedIds },
          blockedTaskId: { notIn: [...deletedIds, ...ids.values()] },
        },
        select: { blocked: { select: { ref: true, title: true } } },
      });

      const result = {
        projectId,
        key: project.key,
        name: file.name,
        projectChanged,
        projectChanges,
        created: added.map((t) => ({ ref: t.file.ref, title: t.file.title })),
        changed: changed.map((c) => ({
          ref: c.next.file.ref,
          title: c.next.file.title,
          fields: c.fields,
        })),
        deleted: deleted.map((t) => ({ ref: t.ref!, title: t.title })),
        /** Tickets outside the file that waited for a deleted one. */
        unlinked: [...new Map(lostLinks.map((l) => [l.blocked.ref ?? l.blocked.title, l.blocked])).values()],
        unchangedCount: resolved.length - added.length - changed.length,
      };
      if (options.dryRun) return result;
      if (projectChanged && !options.force) {
        throw new ConflictException({
          code: 'PROJECT_CHANGED',
          message: 'The project changed after this file was copied. Copy it again, or replace anyway.',
        });
      }

      await this.tasksService.deleteTasksInTransaction(tx, organizationId, deletedIds);
      const phases = await this.savePhases(tx, organizationId, project, file.phases);
      const newPeople = [
        ...(await this.createTickets(tx, caller, projectId, ids, phases, added)),
        ...(await this.updateTickets(tx, caller, phases, changed)),
      ];
      // Every ticket is in its new phase now, so phases left out of the file are empty.
      await tx.projectPhase.deleteMany({
        where: { organizationId, id: { in: removedPhases.map((p) => p.id) } },
      });
      await this.createLinks(
        tx,
        caller,
        ids,
        [...added, ...changed.filter((c) => c.fields.includes('dependsOn')).map((c) => c.next)],
        true,
      );
      await tx.project.update({
        where: { organizationId_id: { organizationId, id: projectId } },
        data: { name: file.name, description: file.description || null },
      });
      if (added.length > 0 || changed.some((c) => c.fields.includes('status'))) {
        await cancelHandover(tx, organizationId, projectId);
      }
      await this.notifyAdded(tx, caller, file, newPeople);
      await tx.auditLog.create({
        data: {
          organizationId,
          actorUserId: caller.userId,
          action: 'project.replaced',
          entityType: 'project',
          entityId: projectId,
          metadata: {
            key: project.key,
            created: result.created.map((t) => t.ref),
            changed: result.changed.map((t) => t.ref),
            deleted: result.deleted.map((t) => t.ref),
            forced: projectChanged,
          },
        },
      });
      const projectFinished =
        rows.some((t) => t.workflowStatus !== 'done')
          ? await checkProjectFinished(tx, organizationId, scope, projectId)
          : null;
      return { ...result, projectFinished };
    }, TRANSACTION);
  }

  /** Adds new phases and puts all of them in order. Removing comes last, after tickets moved. */
  private async savePhases(tx: Tx, organizationId: string, project: ProjectRow, names: string[]) {
    const existing = new Map(project.phases.map((p) => [p.name, p]));
    const saved: Array<{ id: string; name: string }> = [];
    for (const [position, name] of names.entries()) {
      const phase = existing.get(name);
      saved.push(
        phase
          ? await tx.projectPhase.update({ where: { id: phase.id }, data: { position } })
          : await tx.projectPhase.create({
              data: { organizationId, projectId: project.id, name, position },
            }),
      );
    }
    return saved;
  }

  /** Returns the user id of every person put on a ticket, once per ticket. */
  private async createTickets(
    tx: Tx,
    caller: AuthenticatedUser,
    projectId: string,
    ids: Map<string, string>,
    phases: Array<{ id: string; name: string }>,
    tickets: ResolvedTicket[],
  ): Promise<string[]> {
    if (tickets.length === 0) return [];
    const organizationId = caller.organizationId;
    const phaseIds = new Map(phases.map((p) => [p.name, p.id]));
    const start = Date.now();

    await tx.task.createMany({
      data: tickets.map((t, index) => ({
        id: ids.get(t.file.ref)!,
        organizationId,
        projectId,
        phaseId: phaseIds.get(t.file.phase)!,
        ref: t.file.ref,
        title: t.file.title,
        description: t.file.description || null,
        priority: t.file.priority,
        dueDate: t.file.dueDate ? new Date(`${t.file.dueDate}T00:00:00Z`) : null,
        assignmentType: t.people.length > 0 ? ('individual' as const) : ('unassigned' as const),
        departmentId: t.departmentId,
        requiresReview: t.file.requiresReview,
        workflowStatus: t.file.status ?? 'todo',
        createdBy: caller.userId,
        // Tickets are listed by creation time; this keeps the order of the file.
        createdAt: new Date(start + index),
      })),
    });

    const events: Prisma.TaskStatusEventCreateManyInput[] = [];
    const assignments = tickets.flatMap((t) => {
      const status = t.file.status ?? 'todo';
      const event = { organizationId, toStatus: status, actorUserId: caller.userId };
      if (t.people.length === 0) events.push({ ...event, taskId: ids.get(t.file.ref)! });
      return t.people.map((person) => {
        const id = randomUUID();
        events.push({ ...event, assignmentId: id });
        return newAssignment(organizationId, id, ids.get(t.file.ref)!, person.id, status);
      });
    });
    await tx.taskAssignment.createMany({ data: assignments });
    await tx.taskStatusEvent.createMany({ data: events });
    await tx.subTask.createMany({
      data: tickets.flatMap((t) =>
        t.file.checklist.map((item, index) => ({
          organizationId,
          taskId: ids.get(t.file.ref)!,
          createdBy: caller.userId,
          title: item.title,
          description: item.description || null,
          status: item.done ? ('COMPLETED' as const) : ('PENDING' as const),
          completedAt: item.done ? new Date(start) : null,
          createdAt: new Date(start + index),
        })),
      ),
    });
    return tickets.flatMap((t) => t.people.map((p) => p.userId));
  }

  private async updateTickets(
    tx: Tx,
    caller: AuthenticatedUser,
    phases: Array<{ id: string; name: string }>,
    changes: Array<{ row: TicketRow; next: ResolvedTicket; fields: string[] }>,
  ): Promise<string[]> {
    const organizationId = caller.organizationId;
    const phaseIds = new Map(phases.map((p) => [p.name, p.id]));
    const now = new Date();
    const notified: string[] = [];

    for (const { row, next, fields } of changes) {
      const { file } = next;
      const status: AssignmentStatus = file.status ?? row.workflowStatus;

      if (fields.includes('assignees')) {
        notified.push(...(await this.savePeople(tx, caller, row, next.people, status, now)));
      }
      if (fields.includes('status')) {
        const kept = new Set(next.people.map((p) => p.id));
        const staying = activeOf(row).filter((a) => kept.has(a.employeeId));
        await moveAssignments(tx, {
          organizationId,
          actorUserId: caller.userId,
          assignments: staying,
          status: status as MoveStatus,
          now,
        });
        if (next.people.length === 0) {
          await tx.taskStatusEvent.create({
            data: {
              organizationId,
              taskId: row.id,
              fromStatus: row.workflowStatus,
              toStatus: status,
              actorUserId: caller.userId,
            },
          });
        }
      }
      if (fields.includes('checklist')) await this.saveChecklist(tx, caller, row, file, now);

      await tx.task.update({
        where: { organizationId_id: { organizationId, id: row.id } },
        data: {
          title: file.title,
          description: file.description || null,
          priority: file.priority,
          dueDate: file.dueDate ? new Date(`${file.dueDate}T00:00:00Z`) : null,
          requiresReview: file.requiresReview,
          departmentId: next.departmentId,
          phaseId: phaseIds.get(file.phase)!,
          ...(fields.includes('status') ? { workflowStatus: status } : {}),
          ...(fields.includes('assignees') && row.assignmentType !== 'team'
            ? { assignmentType: next.people.length > 0 ? 'individual' : 'unassigned' }
            : {}),
        },
      });
    }
    return notified;
  }

  /** People taken off keep their past work; people added start at the ticket's status. */
  private async savePeople(
    tx: Tx,
    caller: AuthenticatedUser,
    row: TicketRow,
    people: Person[],
    status: AssignmentStatus,
    now: Date,
  ): Promise<string[]> {
    const organizationId = caller.organizationId;
    const wanted = new Set(people.map((p) => p.id));
    const before = new Map(row.assignments.map((a) => [a.employeeId, a]));
    const event = { organizationId, actorUserId: caller.userId };
    const events: Prisma.TaskStatusEventCreateManyInput[] = [];

    const joining = people.filter((p) => (before.get(p.id)?.status ?? 'cancelled') === 'cancelled');
    const returning = joining.flatMap((p) => before.get(p.id) ?? []);
    const fresh = joining.filter((p) => !before.has(p.id));
    const leaving = activeOf(row).filter((a) => !wanted.has(a.employeeId));

    await tx.taskAssignment.updateMany({
      where: { organizationId, id: { in: returning.map((a) => a.id) } },
      data: { status, completedAt: status === 'done' ? now : null },
    });
    const created = fresh.map((p) => newAssignment(organizationId, randomUUID(), row.id, p.id, status));
    await tx.taskAssignment.createMany({ data: created });
    await tx.taskAssignment.updateMany({
      where: { organizationId, id: { in: leaving.map((a) => a.id) } },
      data: { status: 'cancelled' },
    });
    for (const a of returning) {
      events.push({ ...event, assignmentId: a.id, fromStatus: 'cancelled', toStatus: status });
    }
    for (const a of created) events.push({ ...event, assignmentId: a.id, toStatus: status });
    for (const a of leaving) {
      events.push({ ...event, assignmentId: a.id, fromStatus: a.status, toStatus: 'cancelled' });
    }
    await tx.taskStatusEvent.createMany({ data: events });
    return joining.map((p) => p.userId);
  }

  private async saveChecklist(
    tx: Tx,
    caller: AuthenticatedUser,
    row: TicketRow,
    file: FileTicket,
    now: Date,
  ) {
    const organizationId = caller.organizationId;
    const matched = matchChecklist(row, file);
    const gone = row.subTasks.filter((s) => !matched.some((m) => m.row?.id === s.id));
    await tx.subTask.deleteMany({ where: { organizationId, id: { in: gone.map((s) => s.id) } } });
    for (const { item, row: step } of matched) {
      if (!step) continue;
      const wasDone = step.status === 'COMPLETED';
      const done = item.done ?? wasDone;
      if (done === wasDone && (item.description || null) === step.description) continue;
      await tx.subTask.update({
        where: { id: step.id },
        data: {
          description: item.description || null,
          ...(done === wasDone
            ? {}
            : { status: done ? 'COMPLETED' : 'PENDING', completedAt: done ? now : null }),
        },
      });
    }
    await tx.subTask.createMany({
      data: matched
        .filter((m) => !m.row)
        .map(({ item }, index) => ({
          organizationId,
          taskId: row.id,
          createdBy: caller.userId,
          title: item.title,
          description: item.description || null,
          status: item.done ? ('COMPLETED' as const) : ('PENDING' as const),
          completedAt: item.done ? now : null,
          createdAt: new Date(now.getTime() + index),
        })),
    });
  }

  /** With `replace`, first removes the links a file can name; others stay as they are. */
  private async createLinks(
    tx: Tx,
    caller: AuthenticatedUser,
    ids: Map<string, string>,
    tickets: ResolvedTicket[],
    replace = false,
  ) {
    const organizationId = caller.organizationId;
    if (replace) {
      await tx.taskDependency.deleteMany({
        where: {
          organizationId,
          blockedTaskId: { in: tickets.map((t) => ids.get(t.file.ref)!) },
          blocker: { is: { status: 'active', ref: { not: null } } },
        },
      });
    }
    await tx.taskDependency.createMany({
      data: tickets.flatMap((t) =>
        t.blockerIds.map((blockerTaskId) => ({
          organizationId,
          blockerTaskId,
          blockedTaskId: ids.get(t.file.ref)!,
          createdBy: caller.userId,
        })),
      ),
    });
  }

  /** One summary per person and file, not one message per ticket. */
  private async notifyAdded(
    tx: Tx,
    caller: AuthenticatedUser,
    project: FileProject,
    userIds: string[],
  ) {
    const counts = new Map<string, number>();
    for (const id of userIds) counts.set(id, (counts.get(id) ?? 0) + 1);
    const fileId = randomUUID();
    await NotificationsService.emitNotifications(tx, {
      organizationId: caller.organizationId,
      excludeUserId: caller.userId,
      events: [...counts].map(([userId, count]) => ({
        userId,
        type: 'task.assigned',
        title: `${count} new ${count === 1 ? 'ticket' : 'tickets'} for you in ${project.name}`,
        payload: { projectKey: project.key, count, href: '/tasks' },
        dedupeKey: `task.assigned:file:${fileId}:${userId}`,
      })),
    });
  }
}

function newAssignment(
  organizationId: string,
  id: string,
  taskId: string,
  employeeId: string,
  status: AssignmentStatus,
) {
  const now = new Date();
  return {
    id,
    organizationId,
    taskId,
    employeeId,
    status,
    startedAt: status === 'in_progress' ? now : null,
    completedAt: status === 'done' ? now : null,
  };
}

/** Pairs each checklist item in the file with the existing step of the same title. */
function matchChecklist(row: TicketRow, file: FileTicket) {
  const left = [...row.subTasks];
  return file.checklist.map((item) => {
    const at = left.findIndex((s) => s.title === item.title);
    return { item, row: at === -1 ? null : left.splice(at, 1)[0] };
  });
}

function changedFields(row: TicketRow, next: ResolvedTicket): string[] {
  const { file } = next;
  const steps = matchChecklist(row, file);
  const checklistSame =
    steps.length === row.subTasks.length &&
    steps.every(
      ({ item, row: step }) =>
        step !== null &&
        (item.description || null) === step.description &&
        (item.done ?? step.status === 'COMPLETED') === (step.status === 'COMPLETED'),
    );
  const same: Record<string, boolean> = {
    title: file.title === row.title,
    phase: file.phase === row.phase!.name,
    description: (file.description || null) === row.description,
    department: next.departmentId === row.departmentId,
    status: file.status === undefined || file.status === row.workflowStatus,
    assignees: sameSet(
      next.people.map((p) => p.id),
      activeOf(row).map((a) => a.employeeId),
    ),
    priority: file.priority === row.priority,
    dueDate: file.dueDate === isoDate(row.dueDate),
    requiresReview: file.requiresReview === row.requiresReview,
    dependsOn: sameSet(
      next.blockerIds,
      row.waitsFor.map((d) => d.blockerTaskId),
    ),
    checklist: checklistSame,
  };
  return Object.keys(same).filter((field) => !same[field]);
}
