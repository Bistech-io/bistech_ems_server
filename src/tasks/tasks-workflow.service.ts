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
  CreateCommentDto,
  CreateSubmissionDto,
  ListCommentsQueryDto,
  ListSubmissionsQueryDto,
  RequestTaskReviewDto,
  ReviewSubmissionDto,
  UpdateAssignmentStatusDto,
} from './dto/task-workflow.dto.js';
import { cancelHandover, checkProjectFinished } from './project-finish.js';
import { assertCanSubmitFromStatus } from './task-state-machine.js';
import { TasksRepository } from './tasks.repository.js';
import {
  buildTicketScope,
  isTicketInScope,
  isTicketVisible,
  isWholeProjectInScope,
  PROJECT_SCOPE_SELECT,
} from './ticket-scope.js';

/** The task is always locked before its assignments, so moves cannot deadlock each other. */
async function lockTaskOfAssignment(
  tx: Prisma.TransactionClient,
  organizationId: string,
  assignmentId: string,
): Promise<void> {
  await tx.$queryRaw`
    SELECT t.id FROM tasks t
    JOIN task_assignments a ON a.task_id = t.id
    WHERE a.id = ${assignmentId}::uuid AND a.organization_id = ${organizationId}::uuid
    FOR UPDATE OF t`;
}

@Injectable()
export class TasksWorkflowService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tasksRepo: TasksRepository,
  ) {}

  private hashPayload(payload: unknown): string {
    return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  }

  async getAssignmentById(assignmentId: string, caller: AuthenticatedUser) {
    const orgId = caller.organizationId;
    const isSuperAdmin = hasPermission(caller, 'task.read', 'org');
    const isDeptHead =
      isDepartmentHeadRole(caller.roles) ||
      (!isSuperAdmin && hasPermission(caller, 'task.read', 'department'));
    const [callerCtx, assignment] = await Promise.all([
      this.tasksRepo.findCallerEmployeeContext(orgId, caller.userId),
      this.prisma.taskAssignment.findUnique({
        where: {
          organizationId_id: { organizationId: orgId, id: assignmentId },
        },
        include: {
          task: {
            include: {
              department: { select: { id: true, name: true } },
              team: { select: { id: true, name: true } },
              creator: { select: { id: true, displayName: true } },
              project: { select: PROJECT_SCOPE_SELECT },
            },
          },
          employee: {
            select: {
              id: true,
              employeeCode: true,
              firstName: true,
              lastName: true,
            },
          },
          submissions: {
            orderBy: { version: 'desc' },
            include: {
              reviewer: { select: { id: true, displayName: true } },
            },
          },
          statusEvents: {
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            include: {
              actor: { select: { id: true, displayName: true } },
            },
          },
        },
      }),
    ]);

    if (!assignment) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Task assignment not found',
      });
    }

    const isAssignee = callerCtx.employeeId === assignment.employeeId;
    const isCreator = assignment.task.createdBy === caller.userId;
    const isManagedHead =
      (isDeptHead && callerCtx.headedDepartmentIds.includes(assignment.task.departmentId)) ||
      isWholeProjectInScope(buildTicketScope(caller, callerCtx), assignment.task.project);

    if (!isSuperAdmin && !isManagedHead && !isCreator && !isAssignee) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Task assignment not found',
      });
    }

    return {
      id: assignment.id,
      status: assignment.status,
      startedAt: assignment.startedAt ? assignment.startedAt.toISOString() : null,
      submittedAt: assignment.submittedAt ? assignment.submittedAt.toISOString() : null,
      completedAt: assignment.completedAt ? assignment.completedAt.toISOString() : null,
      employee: {
        id: assignment.employee.id,
        employeeCode: assignment.employee.employeeCode,
        fullName: `${assignment.employee.firstName} ${assignment.employee.lastName}`.trim(),
      },
      task: {
        id: assignment.task.id,
        title: assignment.task.title,
        description: assignment.task.description,
        priority: assignment.task.priority,
        dueDate: assignment.task.dueDate
          ? assignment.task.dueDate.toISOString().slice(0, 10)
          : null,
        assignmentType: assignment.task.assignmentType,
        requiresReview: assignment.task.requiresReview,
        status: assignment.task.status,
        department: assignment.task.department,
        team: assignment.task.team,
        creator: assignment.task.creator,
      },
      submissions: assignment.submissions.map((s) => ({
        id: s.id,
        version: s.version,
        note: s.note,
        links: s.links,
        reviewStatus: s.reviewStatus,
        submittedAt: s.submittedAt.toISOString(),
        reviewedAt: s.reviewedAt ? s.reviewedAt.toISOString() : null,
        reviewNote: s.reviewNote,
        reviewer: s.reviewer,
      })),
      timeline: assignment.statusEvents.map((e) => ({
        id: e.id,
        fromStatus: e.fromStatus,
        toStatus: e.toStatus,
        actor: e.actor,
        createdAt: e.createdAt.toISOString(),
      })),
    };
  }

  async updateAssignmentStatus(
    assignmentId: string,
    dto: UpdateAssignmentStatusDto,
    caller: AuthenticatedUser,
    expectedTaskId?: string,
  ) {
    const orgId = caller.organizationId;
    const callerCtx = await this.tasksRepo.findCallerEmployeeContext(orgId, caller.userId);
    const scope = buildTicketScope(caller, callerCtx);

    return this.prisma.$transaction(async (tx) => {
      await lockTaskOfAssignment(tx, orgId, assignmentId);
      const assignment = await tx.taskAssignment.findUnique({
        where: {
          organizationId_id: { organizationId: orgId, id: assignmentId },
        },
        include: {
          employee: { select: { userId: true } },
          task: {
            select: {
              id: true,
              title: true,
              status: true,
              departmentId: true,
              createdBy: true,
              project: { select: { ...PROJECT_SCOPE_SELECT, id: true, handedOverAt: true } },
            },
          },
        },
      });

      if (!assignment) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Task assignment not found',
        });
      }

      if (expectedTaskId && assignment.task.id && assignment.task.id !== expectedTaskId) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Task assignment not found',
        });
      }

      const isAssignee =
        callerCtx.employeeId !== null && callerCtx.employeeId === assignment.employeeId;

      if (!isAssignee && !isTicketInScope(scope, { ...assignment.task, assignments: [] })) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Task assignment not found',
        });
      }

      if (assignment.task.status === 'cancelled' || assignment.status === 'cancelled') {
        throw new ConflictException({
          code: 'INVALID_TASK_TRANSITION',
          message: 'Cannot update status of a cancelled task',
        });
      }

      if (assignment.status === dto.status) {
        return {
          id: assignment.id,
          status: assignment.status,
          startedAt: assignment.startedAt ? assignment.startedAt.toISOString() : null,
          completedAt: assignment.completedAt ? assignment.completedAt.toISOString() : null,
          updatedAt: new Date().toISOString(),
        };
      }

      const now = new Date();
      const nextCompletedAt =
        dto.status === 'done'
          ? now
          : dto.status === 'todo' ||
              dto.status === 'in_progress' ||
              dto.status === 'changes_requested'
            ? null
            : assignment.completedAt;

      const updated = await tx.taskAssignment.update({
        where: {
          organizationId_id: { organizationId: orgId, id: assignmentId },
        },
        data: {
          status: dto.status,
          startedAt:
            dto.status === 'in_progress' && !assignment.startedAt
              ? now
              : assignment.startedAt,
          submittedAt:
            dto.status === 'in_review' && !assignment.submittedAt
              ? now
              : assignment.submittedAt,
          completedAt: nextCompletedAt,
        },
      });

      if (
        dto.status === 'done' ||
        dto.status === 'changes_requested'
      ) {
        const pending = {
          organizationId: orgId,
          assignmentId: assignment.id,
          reviewStatus: 'pending' as const,
        };
        const result = {
          reviewStatus:
            dto.status === 'done' ? ('approved' as const) : ('changes_requested' as const),
          reviewedAt: now,
          reviewNote: dto.note ?? null,
        };
        await tx.taskSubmission.updateMany({
          where: { ...pending, submittedBy: { not: caller.userId } },
          data: { ...result, reviewedBy: caller.userId },
        });
        // Nobody is recorded as the reviewer of their own submission.
        await tx.taskSubmission.updateMany({ where: pending, data: result });
      }

      if (
        dto.status !== 'done' &&
        dto.status !== 'cancelled' &&
        assignment.task.project?.handedOverAt
      ) {
        await cancelHandover(tx, orgId, assignment.task.project.id);
      }

      await tx.taskStatusEvent.create({
        data: {
          organizationId: orgId,
          assignmentId: assignment.id,
          fromStatus: assignment.status,
          toStatus: dto.status,
          actorUserId: caller.userId,
        },
      });

      const taskTitle = assignment.task.title ?? 'Task';
      const statusEvents = [];
      const assigneeUserId = assignment.employee?.userId;
      const creatorUserId = assignment.task.createdBy;

      if (
        isAssignee &&
        (dto.status === 'in_review' || dto.status === 'done') &&
        creatorUserId &&
        creatorUserId !== caller.userId
      ) {
        statusEvents.push({
          userId: creatorUserId,
          type: 'task.status.changed',
          title: `${taskTitle} moved to ${dto.status === 'in_review' ? 'In Review' : 'Done'}`,
          body: dto.note ?? null,
          payload: {
            taskId: assignment.task.id,
            assignmentId: assignment.id,
            status: dto.status,
            href: `/tasks?taskId=${assignment.task.id}`,
          },
          dedupeKey: `task.status.changed:${assignment.id}:${dto.status}:${Date.now()}`,
        });
      } else if (
        !isAssignee &&
        assigneeUserId &&
        assigneeUserId !== caller.userId
      ) {
        statusEvents.push({
          userId: assigneeUserId,
          type: 'task.status.changed',
          title: `Status updated to ${dto.status.replace('_', ' ')}: ${taskTitle}`,
          body: dto.note ?? null,
          payload: {
            taskId: assignment.task.id,
            assignmentId: assignment.id,
            status: dto.status,
            href: `/tasks?taskId=${assignment.task.id}`,
          },
          dedupeKey: `task.status.changed:${assignment.id}:${dto.status}:${Date.now()}`,
        });
      }

      if (statusEvents.length > 0) {
        await NotificationsService.emitNotifications(tx, {
          organizationId: orgId,
          excludeUserId: caller.userId,
          events: statusEvents,
        });
      }

      return {
        id: updated.id,
        status: updated.status,
        startedAt: updated.startedAt ? updated.startedAt.toISOString() : null,
        completedAt: updated.completedAt ? updated.completedAt.toISOString() : null,
        updatedAt: updated.updatedAt.toISOString(),
        projectFinished:
          dto.status === 'done' || dto.status === 'cancelled'
            ? await checkProjectFinished(tx, orgId, scope, assignment.task.project?.id)
            : null,
      };
    });
  }

  async submitAssignment(
    assignmentId: string,
    dto: CreateSubmissionDto,
    caller: AuthenticatedUser,
    idempotencyKey?: string,
  ) {
    const orgId = caller.organizationId;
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

    return this.prisma.$transaction(async (tx) => {
      await lockTaskOfAssignment(tx, orgId, assignmentId);

      const assignment = await tx.taskAssignment.findUnique({
        where: {
          organizationId_id: { organizationId: orgId, id: assignmentId },
        },
        include: {
          task: {
            select: {
              id: true,
              title: true,
              status: true,
              requiresReview: true,
              departmentId: true,
              createdBy: true,
              projectId: true,
            },
          },
          submissions: {
            orderBy: { version: 'desc' },
            select: { id: true, version: true, reviewStatus: true },
          },
        },
      });

      if (
        !assignment ||
        (!caller.roles.includes('super_admin') &&
          callerCtx.employeeId !== assignment.employeeId)
      ) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Task assignment not found',
        });
      }

      if (assignment.task.status === 'cancelled') {
        throw new ConflictException({
          code: 'INVALID_TASK_TRANSITION',
          message: 'Cannot submit work for a cancelled task',
        });
      }

      assertCanSubmitFromStatus(assignment.status);

      const hasPending = assignment.submissions.some((s) => s.reviewStatus === 'pending');
      if (hasPending) {
        throw new ConflictException({
          code: 'PENDING_SUBMISSION_EXISTS',
          message: 'A pending submission already exists for this assignment',
        });
      }

      const nextVersion = (assignment.submissions[0]?.version ?? 0) + 1;
      const now = new Date();
      const targetStatus = assignment.task.requiresReview ? 'in_review' : 'done';
      const reviewStatus = assignment.task.requiresReview ? 'pending' : 'not_required';

      const submission = await tx.taskSubmission.create({
        data: {
          organizationId: orgId,
          assignmentId: assignment.id,
          version: nextVersion,
          note: dto.note,
          links: dto.links,
          submittedBy: caller.userId,
          reviewStatus,
        },
      });

      await tx.taskAssignment.update({
        where: {
          organizationId_id: { organizationId: orgId, id: assignment.id },
        },
        data: {
          status: targetStatus,
          submittedAt: now,
          completedAt: targetStatus === 'done' ? now : null,
        },
      });

      await tx.taskStatusEvent.create({
        data: {
          organizationId: orgId,
          assignmentId: assignment.id,
          fromStatus: assignment.status,
          toStatus: targetStatus,
          actorUserId: caller.userId,
        },
      });

      if (
        assignment.task.requiresReview &&
        assignment.task.createdBy !== caller.userId
      ) {
        await NotificationsService.emitNotifications(tx, {
          organizationId: orgId,
          events: [
            {
              userId: assignment.task.createdBy,
              type: 'task.submitted',
              title: `Submission ready for review: ${assignment.task.title}`,
              body: `Version ${nextVersion} submitted`,
              payload: {
                taskId: assignment.task.id,
                assignmentId: assignment.id,
                submissionId: submission.id,
                href: `/tasks?taskId=${assignment.task.id}`,
              },
              dedupeKey: `task.submitted:${submission.id}`,
            },
          ],
        });
      }

      await tx.auditLog.create({
        data: {
          organizationId: orgId,
          actorUserId: caller.userId,
          action: 'task.submitted',
          entityType: 'task_submission',
          entityId: submission.id,
          metadata: {
            assignmentId: assignment.id,
            version: nextVersion,
            reviewStatus,
          },
        },
      });

      const projectFinished =
        targetStatus === 'done'
          ? await checkProjectFinished(
              tx,
              orgId,
              buildTicketScope(caller, callerCtx),
              assignment.task.projectId,
            )
          : null;
      const responseData = {
        projectFinished: projectFinished && { ...projectFinished },
        id: submission.id,
        assignmentId: assignment.id,
        version: submission.version,
        note: submission.note,
        links: submission.links,
        reviewStatus: submission.reviewStatus,
        assignmentStatus: targetStatus,
        submittedAt: submission.submittedAt.toISOString(),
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
  }

  async listSubmissions(caller: AuthenticatedUser, query: ListSubmissionsQueryDto) {
    const orgId = caller.organizationId;
    const isSuperAdmin = hasPermission(caller, 'task.review', 'org');
    const isDeptHead =
      isDepartmentHeadRole(caller.roles) ||
      (!isSuperAdmin && hasPermission(caller, 'task.review', 'department'));

    if (!isSuperAdmin && !isDeptHead) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Only Super Admins or Department Heads can access the review queue',
      });
    }

    const callerCtx = await this.tasksRepo.findCallerEmployeeContext(orgId, caller.userId);
    if (!isSuperAdmin && callerCtx.headedDepartmentIds.length === 0) {
      return {
        items: [],
        meta: { page: query.page, limit: query.limit, total: 0, totalPages: 0 },
      };
    }

    const where: Record<string, unknown> = {
      organizationId: orgId,
      ...(query.reviewStatus ? { reviewStatus: query.reviewStatus } : {}),
      assignment: {
        ...(query.employeeId ? { employeeId: query.employeeId } : {}),
        ...(query.taskId ? { taskId: query.taskId } : {}),
        task: {
          ...(query.departmentId ? { departmentId: query.departmentId } : {}),
          ...(!isSuperAdmin
            ? { departmentId: { in: callerCtx.headedDepartmentIds } }
            : {}),
        },
      },
    };

    const skip = (query.page - 1) * query.limit;

    const [total, submissions] = await Promise.all([
      this.prisma.taskSubmission.count({ where }),
      this.prisma.taskSubmission.findMany({
        where,
        skip,
        take: query.limit,
        orderBy: [{ submittedAt: 'desc' }],
        include: {
          submitter: { select: { id: true, displayName: true } },
          reviewer: { select: { id: true, displayName: true } },
          assignment: {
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
              task: {
                select: {
                  id: true,
                  title: true,
                  priority: true,
                  department: { select: { id: true, name: true } },
                },
              },
            },
          },
        },
      }),
    ]);

    return {
      items: submissions.map((s) => ({
        id: s.id,
        version: s.version,
        note: s.note,
        links: s.links,
        reviewStatus: s.reviewStatus,
        reviewNote: s.reviewNote,
        submittedAt: s.submittedAt.toISOString(),
        reviewedAt: s.reviewedAt ? s.reviewedAt.toISOString() : null,
        submitter: s.submitter,
        reviewer: s.reviewer,
        assignment: {
          id: s.assignment.id,
          status: s.assignment.status,
          employee: {
            id: s.assignment.employee.id,
            employeeCode: s.assignment.employee.employeeCode,
            fullName:
              `${s.assignment.employee.firstName} ${s.assignment.employee.lastName}`.trim(),
          },
          task: s.assignment.task,
        },
      })),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit),
      },
    };
  }

  async reviewSubmission(
    submissionId: string,
    dto: ReviewSubmissionDto,
    caller: AuthenticatedUser,
  ) {
    const orgId = caller.organizationId;
    const isSuperAdmin = hasPermission(caller, 'task.review', 'org');
    const isDeptHead =
      isDepartmentHeadRole(caller.roles) ||
      (!isSuperAdmin && hasPermission(caller, 'task.review', 'department'));

    if (!isSuperAdmin && !isDeptHead) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Only Super Admins or Department Heads can review submissions',
      });
    }

    const callerCtx = await this.tasksRepo.findCallerEmployeeContext(orgId, caller.userId);

    return this.prisma.$transaction(async (tx) => {
      const submission = await tx.taskSubmission.findFirst({
        where: { id: submissionId, organizationId: orgId },
        include: {
          assignment: {
            select: {
              id: true,
              status: true,
              task: {
                select: {
                  id: true,
                  title: true,
                  departmentId: true,
                  projectId: true,
                },
              },
            },
          },
        },
      });

      if (!submission) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Task submission not found',
        });
      }

      if (
        !isSuperAdmin &&
        !callerCtx.headedDepartmentIds.includes(submission.assignment.task.departmentId)
      ) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Task submission not found',
        });
      }

      if (submission.submittedBy === caller.userId) {
        throw new UnprocessableEntityException({
          code: 'SELF_REVIEW_NOT_ALLOWED',
          message: 'You cannot review your own submission',
        });
      }

      await lockTaskOfAssignment(tx, orgId, submission.assignment.id);
      const now = new Date();
      const updateResult = await tx.taskSubmission.updateMany({
        where: {
          id: submissionId,
          organizationId: orgId,
          reviewStatus: 'pending',
        },
        data: {
          reviewStatus: dto.decision,
          reviewedBy: caller.userId,
          reviewedAt: now,
          reviewNote: dto.note ?? null,
        },
      });

      if (updateResult.count === 0) {
        throw new ConflictException({
          code: 'ALREADY_REVIEWED',
          message: 'Submission has already been reviewed',
        });
      }

      const nextAssignmentStatus =
        dto.decision === 'approved' ? 'done' : 'changes_requested';

      await tx.taskAssignment.update({
        where: {
          organizationId_id: {
            organizationId: orgId,
            id: submission.assignment.id,
          },
        },
        data: {
          status: nextAssignmentStatus,
          completedAt: dto.decision === 'approved' ? now : null,
        },
      });

      await tx.taskStatusEvent.create({
        data: {
          organizationId: orgId,
          assignmentId: submission.assignment.id,
          fromStatus: submission.assignment.status,
          toStatus: nextAssignmentStatus,
          actorUserId: caller.userId,
        },
      });

      await NotificationsService.emitNotifications(tx, {
        organizationId: orgId,
        events: [
          {
            userId: submission.submittedBy,
            type: 'task.reviewed',
            title:
              dto.decision === 'approved'
                ? `Submission approved: ${submission.assignment.task.title}`
                : `Changes requested: ${submission.assignment.task.title}`,
            body: dto.note ?? null,
            payload: {
              taskId: submission.assignment.task.id,
              assignmentId: submission.assignment.id,
              submissionId: submission.id,
              decision: dto.decision,
              href: `/tasks?taskId=${submission.assignment.task.id}`,
            },
            dedupeKey: `task.reviewed:${submission.id}`,
          },
        ],
      });

      await tx.auditLog.create({
        data: {
          organizationId: orgId,
          actorUserId: caller.userId,
          action: 'task.reviewed',
          entityType: 'task_submission',
          entityId: submission.id,
          metadata: {
            assignmentId: submission.assignment.id,
            decision: dto.decision,
          },
        },
      });

      return {
        id: submission.id,
        assignmentId: submission.assignment.id,
        reviewStatus: dto.decision,
        projectFinished:
          dto.decision === 'approved'
            ? await checkProjectFinished(
                tx,
                orgId,
                buildTicketScope(caller, callerCtx),
                submission.assignment.task.projectId,
              )
            : null,
        assignmentStatus: nextAssignmentStatus,
        reviewedAt: now.toISOString(),
        reviewNote: dto.note ?? null,
      };
    });
  }

  /** Reading comments is open to everyone who can see the ticket; the rest needs it in scope. */
  private async assertCanActOnTask(
    taskId: string,
    caller: AuthenticatedUser,
    access: 'read' | 'write' = 'write',
  ) {
    const orgId = caller.organizationId;
    const isSuperAdmin = hasPermission(caller, 'task.comment', 'org');
    const isDeptHead =
      isDepartmentHeadRole(caller.roles) ||
      (!isSuperAdmin && hasPermission(caller, 'task.comment', 'department'));
    const callerCtx = await this.tasksRepo.findCallerEmployeeContext(orgId, caller.userId);

    const task = await this.prisma.task.findUnique({
      where: { organizationId_id: { organizationId: orgId, id: taskId } },
      include: {
        project: { select: PROJECT_SCOPE_SELECT },
        assignments: {
          where: { status: { not: 'cancelled' } },
          select: {
            id: true,
            status: true,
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

    const isReader =
      access === 'read' && isTicketVisible(buildTicketScope(caller, callerCtx), task);

    // FSD T-17: Board-only viewers cannot read or post comments (404)
    if (!isSuperAdmin && !isManagedHead && !isCreator && !isAssignee && !isReader) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Task not found',
      });
    }

    return task;
  }

  async listComments(
    taskId: string,
    caller: AuthenticatedUser,
    query: ListCommentsQueryDto,
  ) {
    await this.assertCanActOnTask(taskId, caller, 'read');

    const comments = await this.prisma.taskComment.findMany({
      where: {
        organizationId: caller.organizationId,
        taskId,
      },
      take: query.limit + 1,
      ...(query.cursor
        ? {
            cursor: { id: query.cursor },
            skip: 1,
          }
        : {}),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: {
        author: { select: { id: true, displayName: true, email: true } },
      },
    });

    const hasMore = comments.length > query.limit;
    const items = hasMore ? comments.slice(0, query.limit) : comments;
    const nextCursor = hasMore ? items[items.length - 1]?.id ?? null : null;

    return {
      items: items.map((c) => ({
        id: c.id,
        body: c.body,
        author: c.author,
        createdAt: c.createdAt.toISOString(),
      })),
      meta: {
        limit: query.limit,
        nextCursor,
        hasMore,
      },
    };
  }

  async createComment(
    taskId: string,
    dto: CreateCommentDto,
    caller: AuthenticatedUser,
  ) {
    const task = await this.assertCanActOnTask(taskId, caller);
    const orgId = caller.organizationId;

    return this.prisma.$transaction(async (tx) => {
      const comment = await tx.taskComment.create({
        data: {
          organizationId: orgId,
          taskId: task.id,
          authorUserId: caller.userId,
          body: dto.body,
        },
        include: {
          author: { select: { id: true, displayName: true, email: true } },
        },
      });

      const recipientUserIds = new Set<string>();
      if (task.createdBy !== caller.userId) {
        recipientUserIds.add(task.createdBy);
      }
      for (const a of task.assignments) {
        if (a.employee.userId !== caller.userId) {
          recipientUserIds.add(a.employee.userId);
        }
      }

      if (recipientUserIds.size > 0) {
        await NotificationsService.emitNotifications(tx, {
          organizationId: orgId,
          events: Array.from(recipientUserIds).map((uid) => ({
            userId: uid,
            type: 'task.commented',
            title: `New comment on: ${task.title}`,
            body: dto.body.slice(0, 120),
            payload: {
              taskId: task.id,
              commentId: comment.id,
              href: `/tasks?taskId=${task.id}`,
            },
            dedupeKey: `task.commented:${comment.id}:${uid}`,
          })),
        });
      }

      await tx.auditLog.create({
        data: {
          organizationId: orgId,
          actorUserId: caller.userId,
          action: 'task.commented',
          entityType: 'task_comment',
          entityId: comment.id,
          metadata: { taskId: task.id },
        },
      });

      return {
        id: comment.id,
        taskId: comment.taskId,
        body: comment.body,
        author: comment.author,
        createdAt: comment.createdAt.toISOString(),
      };
    });
  }

  async requestTaskReview(
    taskId: string,
    dto: RequestTaskReviewDto,
    caller: AuthenticatedUser,
  ) {
    const task = await this.assertCanActOnTask(taskId, caller);
    const orgId = caller.organizationId;
    const callerCtx = await this.tasksRepo.findCallerEmployeeContext(orgId, caller.userId);

    return this.prisma.$transaction(async (tx) => {
      const recipientUserIds = new Set<string>();
      let transitionedStatus: string | undefined;

      if (dto.targetRole === 'assignee') {
        if (dto.targetEmployeeId) {
          const emp = await tx.employee.findFirst({
            where: { organizationId: orgId, id: dto.targetEmployeeId },
            select: { userId: true },
          });
          if (emp && emp.userId !== caller.userId) {
            recipientUserIds.add(emp.userId);
          }
        } else {
          for (const a of task.assignments) {
            if (a.employee.userId !== caller.userId) {
              recipientUserIds.add(a.employee.userId);
            }
          }
        }
      } else {
        const dept = await tx.department.findFirst({
          where: { organizationId: orgId, id: task.departmentId },
          select: { headEmployee: { select: { userId: true } } },
        });
        if (dept?.headEmployee && dept.headEmployee.userId !== caller.userId) {
          recipientUserIds.add(dept.headEmployee.userId);
        }

        const submittable = (
          task.assignments as Array<{
            id?: string;
            status?: 'todo' | 'in_progress' | 'in_review' | 'changes_requested' | 'done' | 'cancelled';
            employeeId: string;
          }>
        ).filter((a) => {
          const isOpen =
            a.status === 'todo' ||
            a.status === 'in_progress' ||
            a.status === 'changes_requested';
          if (!isOpen || !a.id) return false;
          if (callerCtx.employeeId) {
            return a.employeeId === callerCtx.employeeId;
          }
          return true;
        });

        if (
          submittable.length > 0 &&
          tx.taskAssignment &&
          typeof tx.taskAssignment.updateMany === 'function' &&
          tx.taskStatusEvent &&
          typeof tx.taskStatusEvent.createMany === 'function'
        ) {
          const now = new Date();
          await lockTaskOfAssignment(tx, orgId, submittable[0].id!);
          await tx.taskAssignment.updateMany({
            where: {
              organizationId: orgId,
              id: { in: submittable.map((a) => a.id!) },
            },
            data: {
              status: 'in_review',
              submittedAt: now,
            },
          });
          await tx.taskStatusEvent.createMany({
            data: submittable.map((a) => ({
              organizationId: orgId,
              assignmentId: a.id!,
              fromStatus: a.status!,
              toStatus: 'in_review',
              actorUserId: caller.userId,
            })),
          });
          transitionedStatus = 'in_review';
        }
      }

      if (recipientUserIds.size > 0) {
        const nowKey = Date.now();
        await NotificationsService.emitNotifications(tx, {
          organizationId: orgId,
          events: Array.from(recipientUserIds).map((uid) => ({
            userId: uid,
            type: 'task.review_requested',
            title: `Review requested: ${task.title}`,
            body: dto.note ?? 'Please review this task',
            payload: {
              taskId: task.id,
              targetRole: dto.targetRole,
              href: `/tasks?taskId=${task.id}`,
            },
            dedupeKey: `task.review_requested:${task.id}:${uid}:${nowKey}`,
          })),
        });
      }

      await tx.auditLog.create({
        data: {
          organizationId: orgId,
          actorUserId: caller.userId,
          action: 'task.review_requested',
          entityType: 'task',
          entityId: task.id,
          metadata: {
            targetRole: dto.targetRole,
            notifiedCount: recipientUserIds.size,
            transitionedStatus: transitionedStatus ?? null,
          },
        },
      });

      return {
        taskId: task.id,
        targetRole: dto.targetRole,
        notifiedCount: recipientUserIds.size,
        ...(transitionedStatus ? { assignmentStatus: transitionedStatus } : {}),
      };
    });
  }
}
