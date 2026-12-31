import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { vi } from 'vitest';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import type { PrismaService } from '../database/prisma.service.js';
import { createSubmissionSchema } from './dto/task-workflow.dto.js';
import { TasksWorkflowService } from './tasks-workflow.service.js';
import type { TasksRepository } from './tasks.repository.js';

const ORG_ID = '11111111-1111-1111-1111-111111111111';
const ADMIN_USER_ID = '22222222-2222-2222-2222-222222222222';
const EMP_USER_ID = '33333333-3333-3333-3333-333333333333';
const EMP_ID = '44444444-4444-4444-4444-444444444444';
const DEPT_ID = '55555555-5555-5555-5555-555555555555';
const TASK_ID = '66666666-6666-6666-6666-666666666666';
const ASG_ID = '77777777-7777-7777-7777-777777777777';
const SUB_ID = '88888888-8888-8888-8888-888888888888';

const EMPLOYEE_CALLER: AuthenticatedUser = {
  userId: EMP_USER_ID,
  organizationId: ORG_ID,
  sessionId: 'sess-emp',
  roles: ['employee'],
};

const ADMIN_CALLER: AuthenticatedUser = {
  userId: ADMIN_USER_ID,
  organizationId: ORG_ID,
  sessionId: 'sess-admin',
  roles: ['super_admin'],
};

describe('TasksWorkflowService', () => {
  it('rejects non-https / javascript: links in submission schema (T-28)', () => {
    expect(
      createSubmissionSchema.safeParse({
        note: 'Done',
        links: ['javascript:alert(1)'],
      }).success,
    ).toBe(false);

    expect(
      createSubmissionSchema.safeParse({
        note: 'Done',
        links: ['https://github.com/Bistech-io/bistech_ems/pull/1'],
      }).success,
    ).toBe(true);
  });

  it('blocks self-review with 422 SELF_REVIEW_NOT_ALLOWED (T-18)', async () => {
    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          taskSubmission: {
            findFirst: vi.fn().mockResolvedValue({
              id: SUB_ID,
              submittedBy: ADMIN_USER_ID,
              assignment: {
                id: ASG_ID,
                status: 'in_review',
                task: { id: TASK_ID, title: 'Task A', departmentId: DEPT_ID },
              },
            }),
          },
        }),
      ),
    } as unknown as PrismaService;
    const repo = {
      findCallerEmployeeContext: vi.fn().mockResolvedValue({
        employeeId: null,
        departmentId: null,
        isActive: false,
        headedDepartmentIds: [],
      }),
    } as unknown as TasksRepository;

    const service = new TasksWorkflowService(prisma, repo);

    await expect(
      service.reviewSubmission(SUB_ID, { decision: 'approved' }, ADMIN_CALLER),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('throws 409 ALREADY_REVIEWED when atomic conditional update matches 0 rows (T-46)', async () => {
    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          taskSubmission: {
            findFirst: vi.fn().mockResolvedValue({
              id: SUB_ID,
              submittedBy: EMP_USER_ID,
              assignment: {
                id: ASG_ID,
                status: 'in_review',
                task: { id: TASK_ID, title: 'Task A', departmentId: DEPT_ID },
              },
            }),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
          },
        }),
      ),
    } as unknown as PrismaService;
    const repo = {
      findCallerEmployeeContext: vi.fn().mockResolvedValue({
        employeeId: null,
        departmentId: null,
        isActive: false,
        headedDepartmentIds: [],
      }),
    } as unknown as TasksRepository;

    const service = new TasksWorkflowService(prisma, repo);

    await expect(
      service.reviewSubmission(SUB_ID, { decision: 'approved' }, ADMIN_CALLER),
    ).rejects.toThrow(ConflictException);
  });

  it('approves pending submission, marks assignment done, appends event, notifies, and audits', async () => {
    const assignmentUpdate = vi.fn().mockResolvedValue({});
    const eventCreate = vi.fn().mockResolvedValue({});
    const notifCreate = vi.fn().mockResolvedValue({});
    const auditCreate = vi.fn().mockResolvedValue({});

    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          taskSubmission: {
            findFirst: vi.fn().mockResolvedValue({
              id: SUB_ID,
              submittedBy: EMP_USER_ID,
              assignment: {
                id: ASG_ID,
                status: 'in_review',
                task: { id: TASK_ID, title: 'Task A', departmentId: DEPT_ID },
              },
            }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
          taskAssignment: { update: assignmentUpdate },
          taskStatusEvent: { create: eventCreate },
          notification: { create: notifCreate },
          auditLog: { create: auditCreate },
        }),
      ),
    } as unknown as PrismaService;
    const repo = {
      findCallerEmployeeContext: vi.fn().mockResolvedValue({
        employeeId: null,
        departmentId: null,
        isActive: false,
        headedDepartmentIds: [],
      }),
    } as unknown as TasksRepository;

    const service = new TasksWorkflowService(prisma, repo);
    const res = await service.reviewSubmission(
      SUB_ID,
      { decision: 'approved', note: 'Looks good' },
      ADMIN_CALLER,
    );

    expect(res.reviewStatus).toBe('approved');
    expect(res.assignmentStatus).toBe('done');
    expect(assignmentUpdate).toHaveBeenCalled();
    expect(eventCreate).toHaveBeenCalled();
    expect(notifCreate).toHaveBeenCalled();
    expect(auditCreate).toHaveBeenCalled();
  });

  it.each([
    ['another department', 'other-dept', false],
    ['the same department', DEPT_ID, true],
  ])(
    'lets someone from %s read comments only if it is their department, and never post (T-17)',
    async (_who, departmentId, mayRead) => {
      const prisma = {
        task: {
          findUnique: vi.fn().mockResolvedValue({
            id: TASK_ID,
            departmentId: DEPT_ID,
            createdBy: ADMIN_USER_ID,
            assignments: [
              { employeeId: 'another-emp-id', employee: { userId: 'another-user-id' } },
            ],
          }),
        },
        taskComment: { findMany: vi.fn().mockResolvedValue([]) },
      } as unknown as PrismaService;
      const repo = {
        findCallerEmployeeContext: vi.fn().mockResolvedValue({
          employeeId: EMP_ID,
          departmentId,
          isActive: true,
          headedDepartmentIds: [],
        }),
      } as unknown as TasksRepository;
      const service = new TasksWorkflowService(prisma, repo);

      const read = service.listComments(TASK_ID, EMPLOYEE_CALLER, { limit: 20 });
      if (mayRead) await expect(read).resolves.toMatchObject({ items: [] });
      else await expect(read).rejects.toThrow(NotFoundException);
      await expect(
        service.createComment(TASK_ID, { body: 'Hello' }, EMPLOYEE_CALLER),
      ).rejects.toThrow(NotFoundException);
    },
  );

  it('allows super_admin to transition assignment status to done with a note', async () => {
    const now = new Date();
    const assignmentUpdate = vi.fn().mockResolvedValue({
      id: ASG_ID,
      status: 'done',
      startedAt: now,
      updatedAt: now,
    });
    const eventCreate = vi.fn().mockResolvedValue({});

    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          taskSubmission: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
          taskAssignment: {
            findUnique: vi.fn().mockResolvedValue({
              id: ASG_ID,
              employeeId: EMP_ID,
              status: 'in_progress',
              startedAt: now,
              completedAt: null,
              task: { status: 'open' },
            }),
            update: assignmentUpdate,
          },
          taskStatusEvent: { create: eventCreate },
        }),
      ),
    } as unknown as PrismaService;
    const repo = {
      findCallerEmployeeContext: vi.fn().mockResolvedValue({
        employeeId: null,
        departmentId: null,
        isActive: false,
        headedDepartmentIds: [],
      }),
    } as unknown as TasksRepository;

    const service = new TasksWorkflowService(prisma, repo);
    const res = await service.updateAssignmentStatus(
      ASG_ID,
      { status: 'done', note: 'Verified by admin' },
      ADMIN_CALLER,
    );

    expect(res.status).toBe('done');
    expect(assignmentUpdate).toHaveBeenCalled();
    expect(eventCreate).toHaveBeenCalled();
  });

  it('notifies department head on requestTaskReview with targetRole dept_head', async () => {
    const createMany = vi.fn().mockResolvedValue({ count: 1 });
    const auditCreate = vi.fn().mockResolvedValue({});

    const prisma = {
      task: {
        findUnique: vi.fn().mockResolvedValue({
          id: TASK_ID,
          title: 'Task A',
          departmentId: DEPT_ID,
          createdBy: ADMIN_USER_ID,
          assignments: [
            {
              employeeId: EMP_ID,
              employee: { userId: EMP_USER_ID },
            },
          ],
        }),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          department: {
            findFirst: vi.fn().mockResolvedValue({
              headEmployee: { userId: 'head-user-1' },
            }),
          },
          notification: { createMany },
          auditLog: { create: auditCreate },
        }),
      ),
    } as unknown as PrismaService;
    const repo = {
      findCallerEmployeeContext: vi.fn().mockResolvedValue({
        employeeId: EMP_ID,
        departmentId: DEPT_ID,
        isActive: true,
        headedDepartmentIds: [],
      }),
    } as unknown as TasksRepository;

    const service = new TasksWorkflowService(prisma, repo);
    const res = await service.requestTaskReview(
      TASK_ID,
      { targetRole: 'dept_head', note: 'Please check' },
      EMPLOYEE_CALLER,
    );

    expect(res).toEqual({
      taskId: TASK_ID,
      targetRole: 'dept_head',
      notifiedCount: 1,
    });
    expect(createMany).toHaveBeenCalled();
    expect(auditCreate).toHaveBeenCalled();
  });

  it('allows dept_head to update department task assignment status to done', async () => {
    const now = new Date();
    const assignmentUpdate = vi.fn().mockResolvedValue({
      id: ASG_ID,
      status: 'done',
      startedAt: now,
      completedAt: now,
      updatedAt: now,
    });
    const eventCreate = vi.fn().mockResolvedValue({});
    const subUpdateMany = vi.fn().mockResolvedValue({ count: 1 });

    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          taskAssignment: {
            findUnique: vi.fn().mockResolvedValue({
              id: ASG_ID,
              employeeId: EMP_ID,
              status: 'in_review',
              startedAt: now,
              submittedAt: now,
              completedAt: null,
              task: { id: TASK_ID, status: 'active', departmentId: DEPT_ID, requiresReview: true },
            }),
            update: assignmentUpdate,
          },
          taskSubmission: { updateMany: subUpdateMany },
          taskStatusEvent: { create: eventCreate },
        }),
      ),
    } as unknown as PrismaService;
    const repo = {
      findCallerEmployeeContext: vi.fn().mockResolvedValue({
        employeeId: 'head-emp-id',
        departmentId: DEPT_ID,
        isActive: true,
        headedDepartmentIds: [DEPT_ID],
      }),
    } as unknown as TasksRepository;

    const service = new TasksWorkflowService(prisma, repo);
    const res = await service.updateAssignmentStatus(
      ASG_ID,
      { status: 'done', note: 'Approved' },
      {
        userId: 'head-user-1',
        organizationId: ORG_ID,
        sessionId: 'sess-head',
        roles: ['dept_head'],
      },
      TASK_ID,
    );

    expect(res.status).toBe('done');
    expect(assignmentUpdate).toHaveBeenCalled();
    expect(subUpdateMany).toHaveBeenCalled();
    expect(eventCreate).toHaveBeenCalled();
  });

  it('allows assignee to mark a task done, also when it asks for a review', async () => {
    const now = new Date();
    const assignmentUpdate = vi.fn().mockResolvedValue({
      id: ASG_ID,
      status: 'done',
      startedAt: now,
      completedAt: now,
      updatedAt: now,
    });
    const eventCreate = vi.fn().mockResolvedValue({});

    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          taskSubmission: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
          taskAssignment: {
            findUnique: vi.fn().mockResolvedValue({
              id: ASG_ID,
              employeeId: EMP_ID,
              status: 'in_progress',
              startedAt: now,
              submittedAt: null,
              completedAt: null,
              task: { id: TASK_ID, status: 'active', departmentId: DEPT_ID, requiresReview: false },
            }),
            update: assignmentUpdate,
          },
          taskStatusEvent: { create: eventCreate },
        }),
      ),
    } as unknown as PrismaService;
    const repo = {
      findCallerEmployeeContext: vi.fn().mockResolvedValue({
        employeeId: EMP_ID,
        departmentId: DEPT_ID,
        isActive: true,
        headedDepartmentIds: [],
      }),
    } as unknown as TasksRepository;

    const service = new TasksWorkflowService(prisma, repo);
    const res = await service.updateAssignmentStatus(
      ASG_ID,
      { status: 'done' },
      EMPLOYEE_CALLER,
      TASK_ID,
    );
    expect(res.status).toBe('done');

    const reviewRequiredPrisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          taskAssignment: {
            findUnique: vi.fn().mockResolvedValue({
              id: ASG_ID,
              employeeId: EMP_ID,
              status: 'in_progress',
              startedAt: now,
              submittedAt: null,
              completedAt: null,
              task: { id: TASK_ID, status: 'active', departmentId: DEPT_ID, requiresReview: true },
            }),
            update: assignmentUpdate,
          },
          taskSubmission: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
          taskStatusEvent: { create: eventCreate },
        }),
      ),
    } as unknown as PrismaService;
    const reviewService = new TasksWorkflowService(reviewRequiredPrisma, repo);
    // A review step is optional: approval often happens in person (FSD 2.8).
    const reviewed = await reviewService.updateAssignmentStatus(
      ASG_ID,
      { status: 'done' },
      EMPLOYEE_CALLER,
      TASK_ID,
    );
    expect(reviewed.status).toBe('done');
  });

  it('transitions open assignments to in_review when requestTaskReview targets dept_head', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const createManyEvents = vi.fn().mockResolvedValue({ count: 1 });
    const createManyNotifs = vi.fn().mockResolvedValue({ count: 1 });

    const prisma = {
      task: {
        findUnique: vi.fn().mockResolvedValue({
          id: TASK_ID,
          title: 'Task Review Persistence',
          departmentId: DEPT_ID,
          createdBy: ADMIN_USER_ID,
          assignments: [
            {
              id: ASG_ID,
              status: 'in_progress',
              employeeId: EMP_ID,
              employee: { userId: EMP_USER_ID },
            },
          ],
        }),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          department: {
            findFirst: vi.fn().mockResolvedValue({
              headEmployee: { userId: 'head-user-1' },
            }),
          },
          taskAssignment: { updateMany },
          taskStatusEvent: { createMany: createManyEvents },
          notification: { createMany: createManyNotifs },
          auditLog: { create: vi.fn().mockResolvedValue({}) },
        }),
      ),
    } as unknown as PrismaService;
    const repo = {
      findCallerEmployeeContext: vi.fn().mockResolvedValue({
        employeeId: EMP_ID,
        departmentId: DEPT_ID,
        isActive: true,
        headedDepartmentIds: [],
      }),
    } as unknown as TasksRepository;

    const service = new TasksWorkflowService(prisma, repo);
    const res = await service.requestTaskReview(
      TASK_ID,
      { targetRole: 'dept_head', note: 'Ready for approval' },
      EMPLOYEE_CALLER,
    );

    expect(res).toMatchObject({
      taskId: TASK_ID,
      assignmentStatus: 'in_review',
    });
    expect(updateMany).toHaveBeenCalled();
    expect(createManyEvents).toHaveBeenCalled();
  });

  it('notifies task creator when assignee moves task status to done', async () => {
    const now = new Date();
    const createManyNotifs = vi.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          taskSubmission: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
          taskAssignment: {
            findUnique: vi.fn().mockResolvedValue({
              id: ASG_ID,
              employeeId: EMP_ID,
              status: 'in_progress',
              startedAt: now,
              submittedAt: null,
              completedAt: null,
              employee: { userId: EMPLOYEE_CALLER.userId },
              task: {
                id: TASK_ID,
                title: 'Prepare Deck',
                status: 'active',
                departmentId: DEPT_ID,
                requiresReview: false,
                createdBy: ADMIN_USER_ID,
              },
            }),
            update: vi.fn().mockResolvedValue({
              id: ASG_ID,
              status: 'done',
              startedAt: now,
              completedAt: now,
              updatedAt: now,
            }),
          },
          taskStatusEvent: { create: vi.fn().mockResolvedValue({}) },
          notification: { createMany: createManyNotifs },
        }),
      ),
    } as unknown as PrismaService;
    const repo = {
      findCallerEmployeeContext: vi.fn().mockResolvedValue({
        employeeId: EMP_ID,
        departmentId: DEPT_ID,
        isActive: true,
        headedDepartmentIds: [],
      }),
    } as unknown as TasksRepository;

    const service = new TasksWorkflowService(prisma, repo);
    await service.updateAssignmentStatus(ASG_ID, { status: 'done' }, EMPLOYEE_CALLER);

    expect(createManyNotifs).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            userId: ADMIN_USER_ID,
            type: 'task.status.changed',
          }),
        ],
      }),
    );
  });
});
