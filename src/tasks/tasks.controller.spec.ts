import {
  CanActivate,
  ExecutionContext,
  INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { vi } from 'vitest';
import { AuthGuard, type AuthenticatedUser } from '../auth/auth.guard.js';
import { HttpExceptionFilter } from '../common/filters/http-exception.filter.js';
import { PrismaService } from '../database/prisma.service.js';
import { TasksWorkflowService } from './tasks-workflow.service.js';
import { TasksController } from './tasks.controller.js';
import { TasksRepository } from './tasks.repository.js';
import { TasksService } from './tasks.service.js';

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_USER_ID = '22222222-2222-4222-8222-222222222222';
const EMP_USER_ID = '33333333-3333-4333-8333-333333333333';
const TASK_ID = '77777777-7777-4777-8777-777777777777';
const OLD_TASK_ID = '88888888-8888-4888-8888-888888888888';

const USERS: Record<string, AuthenticatedUser> = {
  super_admin: {
    userId: ADMIN_USER_ID,
    organizationId: ORG_ID,
    sessionId: 'sess-admin',
    roles: ['super_admin'],
  },
  employee: {
    userId: EMP_USER_ID,
    organizationId: ORG_ID,
    sessionId: 'sess-emp',
    roles: ['employee'],
  },
};

describe('TasksController DELETE & ageBucket HTTP routes', () => {
  let app: INestApplication;
  let tasks: Array<{ id: string; title: string; createdAt: Date }>;

  beforeEach(async () => {
    tasks = [
      { id: TASK_ID, title: 'Recent Task', createdAt: new Date() },
      {
        id: OLD_TASK_ID,
        title: 'Old Task',
        createdAt: new Date('2026-09-01T00:00:00Z'),
      },
    ];

    const matchesCreatedAtFilter = (
      createdAt: Date,
      filter?: { lt?: Date; gte?: Date; lte?: Date },
    ) => {
      if (!filter) return true;
      if (filter.lt && !(createdAt < filter.lt)) return false;
      if (filter.gte && !(createdAt >= filter.gte)) return false;
      if (filter.lte && !(createdAt <= filter.lte)) return false;
      return true;
    };

    const prismaMock = {
      task: {
        count: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
          const filter =
            where.createdAt && typeof where.createdAt === 'object'
              ? (where.createdAt as { lt?: Date; gte?: Date; lte?: Date })
              : undefined;
          return tasks.filter((t) => matchesCreatedAtFilter(t.createdAt, filter)).length;
        }),
        findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
          const filter =
            where.createdAt && typeof where.createdAt === 'object'
              ? (where.createdAt as { lt?: Date; gte?: Date; lte?: Date })
              : undefined;
          const matched = tasks.filter((t) => matchesCreatedAtFilter(t.createdAt, filter));
          return matched.map((t) => ({
            id: t.id,
            title: t.title,
            description: null,
            priority: 'medium',
            dueDate: null,
            assignmentType: 'self',
            requiresReview: false,
            status: 'active',
            department: null,
            team: null,
            creator: null,
            assignments: [],
            subTasks: [],
            createdAt: t.createdAt,
          }));
        }),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          task: {
            findUnique: vi.fn(async ({ where }: { where: { organizationId_id: { id: string } } }) => {
              return tasks.find((t) => t.id === where.organizationId_id.id) ?? null;
            }),
            findMany: vi.fn(
              async ({
                where,
              }: {
                where: { createdAt?: { lt?: Date; gte?: Date; lte?: Date } };
              }) => {
                return tasks
                  .filter((t) => matchesCreatedAtFilter(t.createdAt, where.createdAt))
                  .map((t) => ({ id: t.id }));
              },
            ),
            deleteMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => {
              const before = tasks.length;
              tasks = tasks.filter((t) => !where.id.in.includes(t.id));
              return { count: before - tasks.length };
            }),
          },
          subTask: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
          taskComment: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
          taskAssignment: {
            findMany: vi.fn().mockResolvedValue([]),
            deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
          },
          taskSubmission: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
          taskStatusEvent: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
          auditLog: { create: vi.fn().mockResolvedValue({}) },
        }),
      ),
    } as unknown as PrismaService;

    const repoMock = {
      findCallerEmployeeContext: vi.fn().mockResolvedValue({
        employeeId: null,
        departmentId: null,
        isActive: true,
        headedDepartmentIds: [],
      }),
    } as unknown as TasksRepository;

    const mockGuard: CanActivate = {
      canActivate(ctx: ExecutionContext) {
        const req = ctx.switchToHttp().getRequest();
        const actor = (req.headers['x-test-actor'] as string) || 'super_admin';
        req.user = USERS[actor] ?? USERS.employee;
        return true;
      },
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [TasksController],
      providers: [
        TasksService,
        { provide: TasksWorkflowService, useValue: {} },
        { provide: PrismaService, useValue: prismaMock },
        { provide: TasksRepository, useValue: repoMock },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue(mockGuard)
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('routes DELETE /api/v1/tasks/old and DELETE /api/v1/tasks/:id cleanly for super_admin and enforces RBAC', async () => {
    await request(app.getHttpServer())
      .delete('/api/v1/tasks/old')
      .set('x-test-actor', 'employee')
      .expect(403);

    await request(app.getHttpServer())
      .delete(`/api/v1/tasks/${TASK_ID}`)
      .set('x-test-actor', 'employee')
      .expect(403);

    const oldListRes = await request(app.getHttpServer())
      .get('/api/v1/tasks?olderThan=1m')
      .set('x-test-actor', 'super_admin')
      .expect(200);
    expect(oldListRes.body.data).toHaveLength(1);
    expect(oldListRes.body.data[0].id).toBe(OLD_TASK_ID);

    const oldYear = new Date(oldListRes.body.data[0].createdAt).getUTCFullYear();
    const customListRes = await request(app.getHttpServer())
      .get(`/api/v1/tasks?createdFrom=${oldYear}-01-01&createdTo=${oldYear}-12-31`)
      .set('x-test-actor', 'super_admin')
      .expect(200);
    expect(customListRes.body.data.some((t: { id: string }) => t.id === OLD_TASK_ID)).toBe(true);

    await request(app.getHttpServer())
      .delete('/api/v1/tasks/old?createdFrom=2026-10-10&createdTo=2026-09-01')
      .set('x-test-actor', 'super_admin')
      .expect(400);

    const purgeRes = await request(app.getHttpServer())
      .delete('/api/v1/tasks/old?olderThan=1w')
      .set('x-test-actor', 'super_admin')
      .expect(200);
    expect(purgeRes.body.data).toEqual({ deletedCount: 1 });

    const delRes = await request(app.getHttpServer())
      .delete(`/api/v1/tasks/${TASK_ID}`)
      .set('x-test-actor', 'super_admin')
      .expect(200);
    expect(delRes.body.data).toEqual({ id: TASK_ID, deleted: true });

    await request(app.getHttpServer())
      .delete('/api/v1/tasks/not-a-uuid')
      .set('x-test-actor', 'super_admin')
      .expect(400);

    await request(app.getHttpServer())
      .delete(`/api/v1/tasks/${TASK_ID}`)
      .set('x-test-actor', 'super_admin')
      .expect(404);
  });
});
