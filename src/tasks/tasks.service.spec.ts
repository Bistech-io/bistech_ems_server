import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { vi } from 'vitest';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import type { PrismaService } from '../database/prisma.service.js';
import { TasksRepository } from './tasks.repository.js';
import { TasksService } from './tasks.service.js';
import { createTaskSchema } from './dto/task.dto.js';

const ORG_ID = '11111111-1111-1111-1111-111111111111';
const ADMIN_USER_ID = '22222222-2222-2222-2222-222222222222';
const EMP_USER_ID = '33333333-3333-3333-3333-333333333333';
const EMP_ID = '44444444-4444-4444-4444-444444444444';
const TEAM_ID = '55555555-5555-5555-5555-555555555555';
const DEPT_ID = '66666666-6666-6666-6666-666666666666';
const TASK_ID = '77777777-7777-7777-7777-777777777777';

const SUPER_ADMIN: AuthenticatedUser = {
  userId: ADMIN_USER_ID,
  organizationId: ORG_ID,
  sessionId: 'sess-1',
  roles: ['super_admin'],
};

const EMPLOYEE_CALLER: AuthenticatedUser = {
  userId: EMP_USER_ID,
  organizationId: ORG_ID,
  sessionId: 'sess-2',
  roles: ['employee'],
};

/** Mimics Postgres: returns one row per inserted assignment, with its employee joined in. */
function mockAssignmentBatch() {
  return vi.fn(
    async ({ data }: { data: Array<{ employeeId: string; status: string }> }) =>
      data.map((row, index) => ({
        id: `asg-${index + 1}`,
        status: row.status,
        employeeId: row.employeeId,
        employee: {
          id: row.employeeId,
          employeeCode: `BST-1000${index + 1}`,
          firstName: 'Test',
          lastName: `Employee ${index + 1}`,
        },
      })),
  );
}

describe('TasksService', () => {
  it('allows regular employee and custom roles to create individual multi-assignee tasks across departments', async () => {
    const emp2Id = '99999999-9999-4999-8999-999999999991';
    const emp2UserId = '88888888-8888-4888-8888-888888888881';
    const otherDeptId = '77777777-7777-4777-8777-777777777771';
    const assignmentCreate = mockAssignmentBatch();

    const prisma = {
      employee: {
        findMany: vi.fn().mockResolvedValue([
          { id: EMP_ID, userId: EMP_USER_ID, departmentId: DEPT_ID, employmentStatus: 'active' },
          { id: emp2Id, userId: emp2UserId, departmentId: otherDeptId, employmentStatus: 'active' },
        ]),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          task: {
            create: vi.fn().mockResolvedValue({
              id: TASK_ID,
              title: 'Cross-team task',
              description: null,
              priority: 'medium',
              dueDate: null,
              assignmentType: 'individual',
              requiresReview: true,
              status: 'active',
              department: { id: DEPT_ID, name: 'Engineering' },
              team: null,
              createdAt: new Date('2026-12-01T06:00:00Z'),
            }),
          },
          taskAssignment: { createManyAndReturn: assignmentCreate },
          taskStatusEvent: { createMany: vi.fn().mockResolvedValue({}) },
          notification: { createMany: vi.fn().mockResolvedValue({}) },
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

    const service = new TasksService(prisma, repo);
    const created = await service.createTask(
      {
        title: 'Cross-team task',
        priority: 'medium',
        assignmentType: 'individual',
        assigneeIds: [EMP_ID, emp2Id],
      },
      EMPLOYEE_CALLER,
    );

    expect(created).toMatchObject({
      assignmentType: 'individual',
      progress: { done: 0, total: 2 },
    });
    expect(assignmentCreate).toHaveBeenCalledTimes(1);
    expect(assignmentCreate.mock.calls[0][0].data).toHaveLength(2);
  });

  it('allows custom role or employee creator to assign active org employee via assignTask and list assignee options', async () => {
    const customRoleCaller: AuthenticatedUser = {
      userId: EMP_USER_ID,
      organizationId: ORG_ID,
      sessionId: 'sess-custom',
      roles: ['qa_lead'],
      permissions: { 'task.read': 'own' },
    };
    const otherDeptId = '77777777-7777-4777-8777-777777777772';
    const targetEmpId = '99999999-9999-4999-8999-999999999992';

    const prisma = {
      employee: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: targetEmpId,
            employeeCode: 'BST-10020',
            firstName: 'Tariq',
            lastName: 'Hasan',
            employmentStatus: 'active',
            department: { id: otherDeptId, name: 'Operations' },
            designation: { id: 'des-1', title: 'Coordinator' },
          },
        ]),
      },
      task: {
        findUnique: vi.fn().mockResolvedValue({
          id: TASK_ID,
          title: 'Deploy checklist',
          description: null,
          priority: 'medium',
          dueDate: null,
          assignmentType: 'individual',
          requiresReview: true,
          status: 'active',
          cancelledAt: null,
          cancelReason: null,
          createdBy: EMP_USER_ID,
          departmentId: otherDeptId,
          department: { id: otherDeptId, name: 'Operations' },
          team: null,
          creator: { id: EMP_USER_ID, displayName: 'QA Lead', email: 'qa@bistech.io' },
          assignments: [
            {
              id: 'asg-1',
              status: 'todo',
              employee: {
                id: targetEmpId,
                employeeCode: 'BST-10020',
                firstName: 'Tariq',
                lastName: 'Hasan',
              },
            },
          ],
          createdAt: new Date('2026-12-01T06:00:00Z'),
          updatedAt: new Date('2026-12-01T06:00:00Z'),
        }),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          task: {
            findUnique: vi.fn().mockResolvedValue({
              id: TASK_ID,
              title: 'Deploy checklist',
              priority: 'medium',
              assignmentType: 'self',
              status: 'active',
              createdBy: EMP_USER_ID,
              departmentId: otherDeptId,
              assignments: [],
            }),
            update: vi.fn().mockResolvedValue({}),
          },
          employee: {
            findFirst: vi.fn().mockResolvedValue({
              id: targetEmpId,
              userId: 'other-user-id',
              departmentId: otherDeptId,
              employmentStatus: 'active',
            }),
          },
          taskAssignment: {
            create: vi.fn().mockResolvedValue({ id: 'asg-1' }),
          },
          taskStatusEvent: { create: vi.fn().mockResolvedValue({}) },
          notification: { upsert: vi.fn().mockResolvedValue({}) },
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

    const service = new TasksService(prisma, repo);
    const options = await service.listAssigneeOptions(customRoleCaller);
    expect(options).toHaveLength(1);
    expect(options[0].fullName).toBe('Tariq Hasan');

    const assigned = await service.assignTask(
      TASK_ID,
      { assigneeId: targetEmpId },
      customRoleCaller,
    );
    expect(assigned.assignments).toHaveLength(1);
  });

  it('rejects team task creation when team has no active members (TEAM_EMPTY 422)', async () => {
    const prisma = {
      team: {
        findFirst: vi.fn().mockResolvedValue({
          id: TEAM_ID,
          departmentId: DEPT_ID,
          members: [],
        }),
      },
    } as unknown as PrismaService;
    const repo = {
      findCallerEmployeeContext: vi.fn().mockResolvedValue({
        employeeId: null,
        departmentId: null,
        isActive: false,
        headedDepartmentIds: [],
      }),
    } as unknown as TasksRepository;

    const service = new TasksService(prisma, repo);

    await expect(
      service.createTask(
        {
          title: 'Empty team task',
          priority: 'high',
          assignmentType: 'team',
          teamId: TEAM_ID,
        },
        SUPER_ADMIN,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('creates individual task for Super Admin with assignment, status event, notification, and audit log', async () => {
    const assignmentCreate = mockAssignmentBatch();
    const eventCreate = vi.fn().mockResolvedValue({});
    const notifCreate = vi.fn().mockResolvedValue({});
    const auditCreate = vi.fn().mockResolvedValue({});

    const prisma = {
      employee: {
        findFirst: vi.fn().mockResolvedValue({
          id: EMP_ID,
          userId: EMP_USER_ID,
          departmentId: DEPT_ID,
          employmentStatus: 'active',
        }),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          task: {
            create: vi.fn().mockResolvedValue({
              id: TASK_ID,
              title: 'Prepare Q4 report',
              description: null,
              priority: 'high',
              dueDate: null,
              assignmentType: 'individual',
              requiresReview: true,
              status: 'active',
              department: { id: DEPT_ID, name: 'Engineering' },
              team: null,
              createdAt: new Date('2026-11-23T05:00:00Z'),
            }),
          },
          taskAssignment: { createManyAndReturn: assignmentCreate },
          taskStatusEvent: { createMany: eventCreate },
          notification: { createMany: notifCreate },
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

    const service = new TasksService(prisma, repo);
    const created = await service.createTask(
      {
        title: 'Prepare Q4 report',
        priority: 'high',
        assignmentType: 'individual',
        assigneeId: EMP_ID,
      },
      SUPER_ADMIN,
    );

    expect(created).toMatchObject({
      id: TASK_ID,
      title: 'Prepare Q4 report',
      requiresReview: true,
      progress: { done: 0, total: 1 },
    });
    expect(assignmentCreate).toHaveBeenCalled();
    expect(eventCreate).toHaveBeenCalled();
    expect(notifCreate).toHaveBeenCalled();
    expect(auditCreate).toHaveBeenCalled();
  });

  it('locks requiresReview update once submissions exist', async () => {
    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          task: {
            findUnique: vi.fn().mockResolvedValue({
              id: TASK_ID,
              departmentId: DEPT_ID,
              createdBy: ADMIN_USER_ID,
              status: 'active',
              requiresReview: true,
              assignments: [{ id: 'asg-1', status: 'in_review', _count: { submissions: 1 } }],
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

    const service = new TasksService(prisma, repo);

    await expect(
      service.updateTask(TASK_ID, { requiresReview: false }, SUPER_ADMIN),
    ).rejects.toThrow(ConflictException);
  });

  it('cancels task and open assignments with status events and audit log', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const createManyEvents = vi.fn().mockResolvedValue({ count: 1 });
    const auditCreate = vi.fn().mockResolvedValue({});

    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          task: {
            findUnique: vi.fn().mockResolvedValue({
              id: TASK_ID,
              departmentId: DEPT_ID,
              createdBy: ADMIN_USER_ID,
              status: 'active',
              assignments: [
                { id: 'asg-1', status: 'todo' },
                { id: 'asg-2', status: 'done' },
              ],
            }),
            update: vi.fn().mockResolvedValue({
              id: TASK_ID,
              status: 'cancelled',
              cancelledAt: new Date('2026-11-23T06:00:00Z'),
              cancelReason: 'Superseded by Q1 roadmap',
            }),
          },
          taskAssignment: { updateMany },
          taskStatusEvent: { createMany: createManyEvents },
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

    const service = new TasksService(prisma, repo);
    const result = await service.cancelTask(
      TASK_ID,
      { reason: 'Superseded by Q1 roadmap' },
      SUPER_ADMIN,
    );

    expect(result.status).toBe('cancelled');
    expect(result.cancelledAssignmentsCount).toBe(1);
    expect(updateMany).toHaveBeenCalled();
    expect(createManyEvents).toHaveBeenCalled();
    expect(auditCreate).toHaveBeenCalled();
  });

  it('allows Employee and HR Manager to create self tasks with requiresReview defaulting to false', async () => {
    const assignmentCreate = mockAssignmentBatch();
    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          task: {
            create: vi.fn().mockResolvedValue({
              id: TASK_ID,
              title: 'Personal checklist',
              description: null,
              priority: 'low',
              dueDate: null,
              assignmentType: 'self',
              requiresReview: false,
              status: 'active',
              department: { id: DEPT_ID, name: 'Engineering' },
              team: null,
              createdAt: new Date('2026-11-23T05:00:00Z'),
            }),
          },
          taskAssignment: { createManyAndReturn: assignmentCreate },
          taskStatusEvent: { createMany: vi.fn().mockResolvedValue({}) },
          notification: { createMany: vi.fn() },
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

    const service = new TasksService(prisma, repo);
    const created = await service.createTask(
      {
        title: 'Personal checklist',
        priority: 'low',
        assignmentType: 'self',
      },
      EMPLOYEE_CALLER,
    );

    expect(created).toMatchObject({
      assignmentType: 'self',
      requiresReview: false,
      progress: { done: 0, total: 1 },
    });
    expect(assignmentCreate).toHaveBeenCalled();
  });

  it('allows Department Head to fan out a team task in headed department and rejects other departments with 404', async () => {
    const deptHeadCaller: AuthenticatedUser = {
      userId: 'head-user-id',
      organizationId: ORG_ID,
      sessionId: 'sess-head',
      roles: ['department_head'],
    };

    const assignmentCreate = mockAssignmentBatch();
    const prisma = {
      team: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce({
            id: TEAM_ID,
            departmentId: DEPT_ID,
            members: [
              { employee: { id: EMP_ID, userId: EMP_USER_ID } },
              { employee: { id: 'emp-2', userId: 'user-2' } },
            ],
          })
          .mockResolvedValueOnce({
            id: TEAM_ID,
            departmentId: 'other-dept-id',
            members: [{ employee: { id: EMP_ID, userId: EMP_USER_ID } }],
          }),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          task: {
            create: vi.fn().mockResolvedValue({
              id: TASK_ID,
              title: 'Sprint release prep',
              description: null,
              priority: 'high',
              dueDate: null,
              assignmentType: 'team',
              requiresReview: true,
              status: 'active',
              department: { id: DEPT_ID, name: 'Engineering' },
              team: { id: TEAM_ID, name: 'Core Squad' },
              createdAt: new Date('2026-11-23T05:00:00Z'),
            }),
          },
          taskAssignment: { createManyAndReturn: assignmentCreate },
          taskStatusEvent: { createMany: vi.fn().mockResolvedValue({}) },
          notification: { createMany: vi.fn().mockResolvedValue({}) },
          auditLog: { create: vi.fn().mockResolvedValue({}) },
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

    const service = new TasksService(prisma, repo);
    const created = await service.createTask(
      {
        title: 'Sprint release prep',
        priority: 'high',
        assignmentType: 'team',
        teamId: TEAM_ID,
      },
      deptHeadCaller,
    );

    expect(created).toMatchObject({
      assignmentType: 'team',
      requiresReview: true,
      progress: { done: 0, total: 2 },
    });
    expect(assignmentCreate).toHaveBeenCalledTimes(1);
    expect(assignmentCreate.mock.calls[0][0].data).toHaveLength(2);

    await expect(
      service.createTask(
        {
          title: 'Cross-dept task',
          priority: 'medium',
          assignmentType: 'team',
          teamId: TEAM_ID,
        },
        deptHeadCaller,
      ),
    ).rejects.toThrow();
  });

  it('returns own task assignments with latest review status for GET /tasks/me', async () => {
    const prisma = {
      taskAssignment: {
        count: vi.fn().mockResolvedValue(1),
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'asg-1',
            status: 'changes_requested',
            startedAt: new Date('2026-11-20T09:00:00Z'),
            submittedAt: new Date('2026-11-21T10:00:00Z'),
            completedAt: null,
            task: {
              id: TASK_ID,
              title: 'Build task board UI',
              description: 'Implement board columns',
              priority: 'high',
              dueDate: new Date('2026-11-25T00:00:00Z'),
              assignmentType: 'individual',
              requiresReview: true,
              department: { id: DEPT_ID, name: 'Engineering' },
              team: null,
              creator: {
                id: 'user-creator-1',
                displayName: 'Saad Ferozee',
                email: 'saad@bistech.io',
              },
            },
            submissions: [
              {
                version: 1,
                reviewStatus: 'changes_requested',
                submittedAt: new Date('2026-11-21T10:00:00Z'),
                reviewedAt: new Date('2026-11-21T12:00:00Z'),
                reviewNote: 'Add loading skeleton',
              },
            ],
          },
        ]),
      },
    } as unknown as PrismaService;
    const repo = {
      findCallerEmployeeContext: vi.fn().mockResolvedValue({
        employeeId: EMP_ID,
        departmentId: DEPT_ID,
        isActive: true,
        headedDepartmentIds: [],
      }),
    } as unknown as TasksRepository;

    const service = new TasksService(prisma, repo);
    const res = await service.getMyTasks(EMPLOYEE_CALLER, { page: 1, limit: 20 });

    expect(res.meta.total).toBe(1);
    expect(res.items[0]).toMatchObject({
      assignmentId: 'asg-1',
      status: 'changes_requested',
      task: {
        id: TASK_ID,
        title: 'Build task board UI',
        creator: {
          id: 'user-creator-1',
          displayName: 'Saad Ferozee',
          email: 'saad@bistech.io',
        },
      },
      latestReview: {
        version: 1,
        reviewStatus: 'changes_requested',
        reviewNote: 'Add loading skeleton',
      },
    });
  });

  it('returns reduced department board cards for own department and 404 for another department (T-47)', async () => {
    const prisma = {
      task: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: TASK_ID,
            title: 'API audit',
            priority: 'high',
            dueDate: new Date('2026-11-26T00:00:00Z'),
            creator: {
              id: 'user-creator-1',
              displayName: 'Saad Ferozee',
              email: 'saad@bistech.io',
            },
            assignments: [
              {
                status: 'in_progress',
                employee: { firstName: 'Nadia', lastName: 'Rahman' },
              },
            ],
          },
        ]),
      },
    } as unknown as PrismaService;
    const repo = {
      findCallerEmployeeContext: vi.fn().mockResolvedValue({
        employeeId: EMP_ID,
        departmentId: DEPT_ID,
        isActive: true,
        headedDepartmentIds: [],
      }),
    } as unknown as TasksRepository;

    const service = new TasksService(prisma, repo);
    const cards = await service.getDepartmentBoard(EMPLOYEE_CALLER, {});

    expect(cards).toEqual([
      {
        id: TASK_ID,
        title: 'API audit',
        priority: 'high',
        status: 'in_progress',
        dueDate: '2026-11-26',
        creator: {
          id: 'user-creator-1',
          displayName: 'Saad Ferozee',
          email: 'saad@bistech.io',
        },
        assignees: ['Nadia Rahman'],
      },
    ]);

    await expect(
      service.getDepartmentBoard(EMPLOYEE_CALLER, {
        departmentId: '99999999-9999-9999-9999-999999999999',
      }),
    ).rejects.toThrow();
  });

  it('includes real assignment IDs and statuses in GET /tasks listTasks response', async () => {
    const prisma = {
      task: {
        count: vi.fn().mockResolvedValue(1),
        findMany: vi.fn().mockResolvedValue([
          {
            id: TASK_ID,
            title: 'Persist status task',
            description: null,
            priority: 'high',
            dueDate: null,
            assignmentType: 'individual',
            requiresReview: true,
            status: 'active',
            department: { id: DEPT_ID, name: 'Engineering' },
            team: null,
            creator: { id: ADMIN_USER_ID, displayName: 'Admin' },
            assignments: [
              {
                id: 'asg-real-uuid',
                status: 'in_review',
                employee: {
                  id: EMP_ID,
                  employeeCode: 'BST-10003',
                  firstName: 'Mehedi',
                  lastName: 'Alam',
                },
              },
            ],
            createdAt: new Date('2026-11-30T10:00:00Z'),
          },
        ]),
      },
    } as unknown as PrismaService;
    const repo = {
      findCallerEmployeeContext: vi.fn().mockResolvedValue({
        employeeId: null,
        departmentId: null,
        isActive: false,
        headedDepartmentIds: [],
      }),
    } as unknown as TasksRepository;

    const service = new TasksService(prisma, repo);
    const res = await service.listTasks(SUPER_ADMIN, {
      sort: 'createdAt',
      order: 'desc',
      page: 1,
      limit: 20,
    });

    expect(res.items[0]?.assignments).toEqual([
      {
        id: 'asg-real-uuid',
        status: 'in_review',
        employee: {
          id: EMP_ID,
          employeeCode: 'BST-10003',
          fullName: 'Mehedi Alam',
        },
      },
    ]);
  });

  it('persists employee assignment via assignTask and converts self tasks to individual', async () => {
    const taskUpdate = vi.fn().mockResolvedValue({});
    const asgCreate = vi.fn().mockResolvedValue({ id: 'new-asg-uuid' });
    const eventCreate = vi.fn().mockResolvedValue({});
    const notifUpsert = vi.fn().mockResolvedValue({});
    const auditCreate = vi.fn().mockResolvedValue({});

    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          task: {
            findUnique: vi.fn().mockResolvedValue({
              id: TASK_ID,
              title: 'Unassigned self task',
              priority: 'medium',
              departmentId: DEPT_ID,
              assignmentType: 'self',
              status: 'active',
              assignments: [{ id: 'old-self-asg', employeeId: 'creator-emp', status: 'todo' }],
            }),
            update: taskUpdate,
          },
          employee: {
            findFirst: vi.fn().mockResolvedValue({
              id: EMP_ID,
              userId: EMP_USER_ID,
              departmentId: DEPT_ID,
              employmentStatus: 'active',
            }),
          },
          taskAssignment: {
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            create: asgCreate,
          },
          taskStatusEvent: {
            createMany: vi.fn().mockResolvedValue({ count: 1 }),
            create: eventCreate,
          },
          notification: { upsert: notifUpsert },
          auditLog: { create: auditCreate },
        }),
      ),
      task: {
        findUnique: vi.fn().mockResolvedValue({
          id: TASK_ID,
          title: 'Unassigned self task',
          description: null,
          priority: 'medium',
          dueDate: null,
          assignmentType: 'individual',
          requiresReview: true,
          status: 'active',
          cancelledAt: null,
          cancelReason: null,
          department: { id: DEPT_ID, name: 'Engineering' },
          team: null,
          creator: { id: ADMIN_USER_ID, displayName: 'Admin', email: 'admin@bistech.io' },
          assignments: [
            {
              id: 'new-asg-uuid',
              status: 'todo',
              employee: {
                id: EMP_ID,
                employeeCode: 'BST-10003',
                firstName: 'Mehedi',
                lastName: 'Alam',
              },
            },
          ],
          createdAt: new Date('2026-11-30T10:00:00Z'),
          updatedAt: new Date('2026-11-30T10:05:00Z'),
        }),
      },
    } as unknown as PrismaService;
    const repo = {
      findCallerEmployeeContext: vi.fn().mockResolvedValue({
        employeeId: null,
        departmentId: null,
        isActive: false,
        headedDepartmentIds: [],
      }),
    } as unknown as TasksRepository;

    const service = new TasksService(prisma, repo);
    const updated = await service.assignTask(TASK_ID, { assigneeId: EMP_ID }, SUPER_ADMIN);

    expect(taskUpdate).toHaveBeenCalled();
    expect(asgCreate).toHaveBeenCalled();
    expect(eventCreate).toHaveBeenCalled();
    expect(notifUpsert).toHaveBeenCalled();
    expect(auditCreate).toHaveBeenCalled();
    expect(updated.assignmentType).toBe('individual');
    expect(updated.assignments[0]?.id).toBe('new-asg-uuid');
  });

  it('allows timezone-offset today dueDate while rejecting real past dueDates in createTaskSchema', () => {
    const yesterdayUtc = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const twoMonthsAgo = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    expect(
      createTaskSchema.safeParse({
        title: 'Timezone today task',
        priority: 'low',
        dueDate: yesterdayUtc,
        assignmentType: 'self',
      }).success,
    ).toBe(true);

    const pastCheck = createTaskSchema.safeParse({
      title: 'Past task',
      priority: 'low',
      dueDate: twoMonthsAgo,
      assignmentType: 'self',
    });
    expect(pastCheck.success).toBe(false);
  });

  it('creates individual task assigned to multiple employees via assigneeIds', async () => {
    const emp2Id = '99999999-9999-4999-8999-999999999999';
    const emp2UserId = '88888888-8888-4888-8888-888888888888';
    const assignmentCreate = mockAssignmentBatch();
    const eventCreate = vi.fn().mockResolvedValue({});
    const notifCreate = vi.fn().mockResolvedValue({});

    const prisma = {
      employee: {
        findMany: vi.fn().mockResolvedValue([
          { id: EMP_ID, userId: EMP_USER_ID, departmentId: DEPT_ID, employmentStatus: 'active' },
          { id: emp2Id, userId: emp2UserId, departmentId: DEPT_ID, employmentStatus: 'active' },
        ]),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          task: {
            create: vi.fn().mockResolvedValue({
              id: TASK_ID,
              title: 'Joint sprint audit',
              description: null,
              priority: 'high',
              dueDate: null,
              assignmentType: 'individual',
              requiresReview: true,
              status: 'active',
              department: { id: DEPT_ID, name: 'Engineering' },
              team: null,
              createdAt: new Date('2026-12-01T05:00:00Z'),
            }),
          },
          taskAssignment: { createManyAndReturn: assignmentCreate },
          taskStatusEvent: { createMany: eventCreate },
          notification: { createMany: notifCreate },
          auditLog: { create: vi.fn().mockResolvedValue({}) },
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

    const rfcUuid1 = '44444444-4444-4444-8444-444444444444';
    expect(
      createTaskSchema.safeParse({
        title: 'Joint sprint audit',
        priority: 'high',
        assignmentType: 'individual',
        assigneeIds: [rfcUuid1, emp2Id],
      }).success,
    ).toBe(true);

    const service = new TasksService(prisma, repo);
    const created = await service.createTask(
      {
        title: 'Joint sprint audit',
        priority: 'high',
        assignmentType: 'individual',
        assigneeIds: [EMP_ID, emp2Id],
      },
      SUPER_ADMIN,
    );

    expect(created).toMatchObject({
      assignmentType: 'individual',
      progress: { done: 0, total: 2 },
    });
    expect(created.assignments).toHaveLength(2);
    expect(assignmentCreate).toHaveBeenCalledTimes(1);
    expect(assignmentCreate.mock.calls[0][0].data).toHaveLength(2);
    expect(eventCreate).toHaveBeenCalledTimes(1);
    expect(eventCreate.mock.calls[0][0].data).toHaveLength(2);
    expect(notifCreate).toHaveBeenCalledTimes(1);
    expect(
      notifCreate.mock.calls[0][0].data.map((row: { userId: string }) => row.userId),
    ).toEqual([EMP_USER_ID, emp2UserId]);
  });

  it('creates a task with initial subTasks and returns subTaskProgress in createTask and listTasks', async () => {
    // Returned in reverse to prove the entered order is restored from createdAt.
    const subTaskCreate = vi.fn(
      async ({ data }: { data: Array<Record<string, unknown> & { createdAt: Date }> }) =>
        data
          .map((row, index) => ({ ...row, id: `sub-${index + 1}`, updatedAt: row.createdAt }))
          .reverse(),
    );

    const prisma = {
      employee: {
        findFirst: vi.fn().mockResolvedValue({
          id: EMP_ID,
          userId: EMP_USER_ID,
          departmentId: DEPT_ID,
          employmentStatus: 'active',
        }),
      },
      task: {
        count: vi.fn().mockResolvedValue(1),
        findMany: vi.fn().mockResolvedValue([
          {
            id: TASK_ID,
            title: 'Rollout plan',
            description: null,
            priority: 'medium',
            dueDate: null,
            assignmentType: 'individual',
            requiresReview: true,
            status: 'active',
            department: { id: DEPT_ID, name: 'Engineering' },
            team: null,
            creator: { id: ADMIN_USER_ID, displayName: 'Admin' },
            assignments: [
              {
                id: 'asg-1',
                status: 'todo',
                employee: {
                  id: EMP_ID,
                  employeeCode: 'BST-10003',
                  firstName: 'Mehedi',
                  lastName: 'Alam',
                },
              },
            ],
            subTasks: [{ status: 'COMPLETED' }, { status: 'PENDING' }],
            createdAt: new Date('2026-12-01T06:00:00Z'),
          },
        ]),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          task: {
            create: vi.fn().mockResolvedValue({
              id: TASK_ID,
              title: 'Rollout plan',
              description: null,
              priority: 'medium',
              dueDate: null,
              assignmentType: 'individual',
              requiresReview: true,
              status: 'active',
              department: { id: DEPT_ID, name: 'Engineering' },
              team: null,
              createdAt: new Date('2026-12-01T06:00:00Z'),
            }),
          },
          taskAssignment: { createManyAndReturn: mockAssignmentBatch() },
          taskStatusEvent: { createMany: vi.fn().mockResolvedValue({}) },
          notification: { createMany: vi.fn().mockResolvedValue({}) },
          subTask: { createManyAndReturn: subTaskCreate },
          auditLog: { create: vi.fn().mockResolvedValue({}) },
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

    const rfcEmpId = '44444444-4444-4444-8444-444444444444';
    expect(
      createTaskSchema.safeParse({
        title: 'Rollout plan',
        priority: 'medium',
        assignmentType: 'individual',
        assigneeId: rfcEmpId,
        subTasks: [
          { title: 'Prepare checklist', status: 'COMPLETED' },
          { title: 'Notify stakeholders' },
        ],
      }).success,
    ).toBe(true);

    const service = new TasksService(prisma, repo);
    const created = await service.createTask(
      {
        title: 'Rollout plan',
        priority: 'medium',
        assignmentType: 'individual',
        assigneeId: EMP_ID,
        subTasks: [
          { title: 'Prepare checklist', status: 'COMPLETED' },
          { title: 'Notify stakeholders', status: 'PENDING' },
        ],
      },
      SUPER_ADMIN,
    );

    expect(subTaskCreate).toHaveBeenCalledTimes(1);
    expect(created.subTaskProgress).toEqual({
      total: 2,
      completed: 1,
      inProgress: 0,
      pending: 1,
      completionPercentage: 50,
    });
    expect(created.subTasks.map((sub: { title: string }) => sub.title)).toEqual([
      'Prepare checklist',
      'Notify stakeholders',
    ]);

    const listed = await service.listTasks(SUPER_ADMIN, {
      page: 1,
      limit: 20,
      sort: 'createdAt',
      order: 'desc',
    });
    expect(listed.items[0].subTaskProgress).toEqual({
      total: 2,
      completed: 1,
      inProgress: 0,
      pending: 1,
      completionPercentage: 50,
    });
  });

  it('allows only super_admin to delete tasks and purge 2-month-old tasks', async () => {
    const subTaskDeleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const commentDeleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const submissionDeleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const eventDeleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const assignmentDeleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const taskDeleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const auditCreate = vi.fn().mockResolvedValue({});

    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          task: {
            findUnique: vi.fn().mockResolvedValue({ id: TASK_ID, title: 'Delete me' }),
            findMany: vi.fn().mockResolvedValue([{ id: 'old-task-1' }, { id: 'old-task-2' }]),
            deleteMany: taskDeleteMany,
          },
          subTask: { deleteMany: subTaskDeleteMany },
          taskComment: { deleteMany: commentDeleteMany },
          taskAssignment: {
            findMany: vi.fn().mockResolvedValue([{ id: 'asg-1' }]),
            deleteMany: assignmentDeleteMany,
          },
          taskSubmission: { deleteMany: submissionDeleteMany },
          taskStatusEvent: { deleteMany: eventDeleteMany },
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

    const service = new TasksService(prisma, repo);

    await expect(service.deleteTask(TASK_ID, EMPLOYEE_CALLER)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.deleteOldTasks(EMPLOYEE_CALLER)).rejects.toThrow(
      ForbiddenException,
    );

    const deleted = await service.deleteTask(TASK_ID, SUPER_ADMIN);
    expect(deleted).toEqual({ id: TASK_ID, deleted: true });
    expect(subTaskDeleteMany).toHaveBeenCalled();
    expect(commentDeleteMany).toHaveBeenCalled();
    expect(submissionDeleteMany).toHaveBeenCalled();
    expect(eventDeleteMany).toHaveBeenCalled();
    expect(assignmentDeleteMany).toHaveBeenCalled();
    expect(taskDeleteMany).toHaveBeenCalled();
    expect(auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'task.deleted', entityId: TASK_ID }),
      }),
    );

    const purgedDefault = await service.deleteOldTasks(SUPER_ADMIN);
    expect(purgedDefault).toEqual({ deletedCount: 2 });
    expect(auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'task.old_purged',
          metadata: expect.objectContaining({ olderThan: '2m' }),
        }),
      }),
    );

    const purgedOneWeek = await service.deleteOldTasks(SUPER_ADMIN, { olderThan: '1w' });
    expect(purgedOneWeek).toEqual({ deletedCount: 2 });
    expect(auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'task.old_purged',
          metadata: expect.objectContaining({ olderThan: '1w' }),
        }),
      }),
    );

    const purgedCustom = await service.deleteOldTasks(SUPER_ADMIN, {
      createdFrom: '2026-08-01',
      createdTo: '2026-09-30',
    });
    expect(purgedCustom).toEqual({ deletedCount: 2 });
    expect(auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'task.old_purged',
          metadata: expect.objectContaining({
            createdFrom: '2026-08-01',
            createdTo: '2026-09-30',
          }),
        }),
      }),
    );
  });

  it('filters listTasks by createdAt when olderThan preset or custom date range is provided', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const count = vi.fn().mockResolvedValue(0);
    const prisma = {
      task: { count, findMany },
    } as unknown as PrismaService;
    const repo = {
      findCallerEmployeeContext: vi.fn().mockResolvedValue({
        employeeId: null,
        departmentId: null,
        isActive: false,
        headedDepartmentIds: [],
      }),
    } as unknown as TasksRepository;

    const service = new TasksService(prisma, repo);

    await service.listTasks(SUPER_ADMIN, {
      page: 1,
      limit: 20,
      sort: 'createdAt',
      order: 'desc',
      olderThan: '2w',
    });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          createdAt: { lt: expect.any(Date) },
        }),
      }),
    );

    await service.listTasks(SUPER_ADMIN, {
      page: 1,
      limit: 20,
      sort: 'createdAt',
      order: 'desc',
      createdFrom: '2026-08-01',
      createdTo: '2026-09-15',
    });
    expect(findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          createdAt: {
            gte: new Date('2026-08-01T00:00:00.000Z'),
            lte: new Date('2026-09-15T23:59:59.999Z'),
          },
        }),
      }),
    );

    await service.listTasks(SUPER_ADMIN, {
      page: 1,
      limit: 20,
      sort: 'createdAt',
      order: 'desc',
      ageBucket: 'recent',
    });
    expect(findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          createdAt: { gte: expect.any(Date) },
        }),
      }),
    );
  });

  it('notifies open assignees when a task is updated or cancelled', async () => {
    const createManyNotifs = vi.fn().mockResolvedValue({ count: 1 });
    const upsertNotif = vi.fn().mockResolvedValue({});

    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          task: {
            findUnique: vi.fn().mockResolvedValue({
              id: TASK_ID,
              title: 'Quarterly Review',
              departmentId: DEPT_ID,
              createdBy: 'admin-user-1',
              status: 'active',
              requiresReview: false,
              assignments: [
                {
                  id: 'asg-1',
                  status: 'in_progress',
                  employee: { userId: EMP_USER_ID },
                  _count: { submissions: 0 },
                },
              ],
            }),
            update: vi.fn().mockResolvedValue({
              id: TASK_ID,
              title: 'Quarterly Review v2',
              description: null,
              priority: 'urgent',
              dueDate: null,
              assignmentType: 'individual',
              requiresReview: false,
              status: 'active',
              department: { id: DEPT_ID, name: 'Engineering' },
              team: null,
              cancelledAt: new Date('2026-12-10T09:00:00Z'),
              cancelReason: 'Scope changed',
              updatedAt: new Date('2026-12-10T09:00:00Z'),
            }),
          },
          taskAssignment: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
          taskStatusEvent: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
          notification: { createMany: createManyNotifs, upsert: upsertNotif },
          auditLog: { create: vi.fn().mockResolvedValue({}) },
        }),
      ),
    } as unknown as PrismaService;

    const repo = {
      findCallerEmployeeContext: vi.fn().mockResolvedValue({
        employeeId: null,
        departmentId: null,
        isActive: true,
        headedDepartmentIds: [],
      }),
    } as unknown as TasksRepository;

    const service = new TasksService(prisma, repo);
    await service.updateTask(
      TASK_ID,
      { title: 'Quarterly Review v2', priority: 'urgent' },
      SUPER_ADMIN,
    );
    expect(createManyNotifs).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            userId: EMP_USER_ID,
            type: 'task.updated',
          }),
        ],
      }),
    );

    await service.cancelTask(TASK_ID, { reason: 'Scope changed' }, SUPER_ADMIN);
    expect(upsertNotif).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          userId: EMP_USER_ID,
          type: 'task.cancelled',
        }),
      }),
    );
  });
});
