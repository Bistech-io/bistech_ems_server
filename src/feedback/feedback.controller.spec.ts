import { type CanActivate, type ExecutionContext, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { AuthGuard, type AuthenticatedUser } from '../auth/auth.guard.js';
import { HttpExceptionFilter } from '../common/filters/http-exception.filter.js';
import { PrismaService } from '../database/prisma.service.js';
import { FeedbackController } from './feedback.controller.js';
import { FeedbackService } from './feedback.service.js';

const ORG_ID = '11111111-1111-1111-1111-111111111111';
const EMP_USER_ID = '22222222-2222-2222-2222-222222222222';
const HR_USER_ID = '33333333-3333-3333-3333-333333333333';
const ADMIN_USER_ID = '44444444-4444-4444-4444-444444444444';
const OTHER_USER_ID = '55555555-5555-5555-5555-555555555555';
const OPINION_ID = '66666666-6666-4666-8666-666666666666';

const USERS_BY_ROLE: Record<string, AuthenticatedUser> = {
  employee: {
    userId: EMP_USER_ID,
    organizationId: ORG_ID,
    sessionId: 'sess-emp',
    roles: ['employee'],
  },
  hr_manager: {
    userId: HR_USER_ID,
    organizationId: ORG_ID,
    sessionId: 'sess-hr',
    roles: ['hr_manager'],
  },
  super_admin: {
    userId: ADMIN_USER_ID,
    organizationId: ORG_ID,
    sessionId: 'sess-admin',
    roles: ['super_admin'],
  },
  other_dept_head: {
    userId: OTHER_USER_ID,
    organizationId: ORG_ID,
    sessionId: 'sess-head',
    roles: ['department_head'],
  },
};

describe('FeedbackController (HTTP)', () => {
  let app: INestApplication;
  let storedNotices: Array<Record<string, unknown>>;
  let storedOpinions: Array<Record<string, unknown>>;
  let storedStickyNotes: Array<Record<string, unknown>>;

  beforeEach(async () => {
    storedNotices = [];
    storedStickyNotes = [];
    storedOpinions = [
      {
        id: OPINION_ID,
        organizationId: ORG_ID,
        submittedBy: EMP_USER_ID,
        kind: 'issue',
        category: 'workplace',
        subject: 'WiFi drops on 3rd floor',
        body: 'The WiFi disconnects every 20 minutes near meeting room B.',
        status: 'open',
        resolutionNote: null,
        handledBy: null,
        handledAt: null,
        createdAt: new Date('2026-11-25T08:00:00Z'),
        updatedAt: new Date('2026-11-25T08:00:00Z'),
        submitter: {
          id: EMP_USER_ID,
          displayName: 'Ashikur Rahman',
          email: 'ashik@bistech.io',
        },
        handler: null,
        _count: { stickyNotes: 0 },
      },
    ];

    const filterNotices = (where: Record<string, unknown>) =>
      storedNotices.filter((r) => {
        if (r.organizationId !== where.organizationId) return false;
        if (where.category && r.category !== where.category) return false;
        if (where.status && r.status !== where.status) return false;
        const orList = where.OR as Array<Record<string, unknown>> | undefined;
        if (orList) {
          const gtDate = (orList[1]?.pinExpiresAt as { gt?: Date } | undefined)?.gt;
          if (r.pinExpiresAt && gtDate && (r.pinExpiresAt as Date) <= gtDate) {
            return false;
          }
        }
        return true;
      });

    const filterOpinions = (where: Record<string, unknown>) =>
      storedOpinions.filter(
        (r) =>
          r.organizationId === where.organizationId &&
          (!where.kind || r.kind === where.kind) &&
          (!where.category || r.category === where.category) &&
          (!where.status || r.status === where.status),
      );

    const filterStickyNotes = (where: {
      organizationId: string;
      noticeId?: string;
      opinionId?: string;
    }) =>
      storedStickyNotes.filter(
        (c) =>
          c.organizationId === where.organizationId &&
          (where.noticeId ? c.noticeId === where.noticeId : true) &&
          (where.opinionId ? c.opinionId === where.opinionId : true),
      );

    const boardNoticeOps = {
      deleteMany: vi.fn(
        async ({ where }: { where: { organizationId: string; pinExpiresAt?: { lte?: Date } } }) => {
          const cutoff = where.pinExpiresAt?.lte;
          const before = storedNotices.length;
          if (cutoff) {
            const expiredIds = new Set(
              storedNotices
                .filter(
                  (r) =>
                    r.organizationId === where.organizationId &&
                    r.pinExpiresAt &&
                    (r.pinExpiresAt as Date) <= cutoff,
                )
                .map((r) => r.id),
            );
            storedNotices = storedNotices.filter((r) => !expiredIds.has(r.id));
            storedStickyNotes = storedStickyNotes.filter((c) => !expiredIds.has(c.noticeId));
          }
          return { count: before - storedNotices.length };
        },
      ),
      count: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        filterNotices(where).length,
      ),
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        filterNotices(where),
      ),
      findFirst: vi.fn(
        async ({ where }: { where: { id: string; organizationId: string } }) =>
          storedNotices.find(
            (r) => r.id === where.id && r.organizationId === where.organizationId,
          ) ?? null,
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          id: '77777777-7777-4777-8777-777777777771',
          organizationId: data.organizationId,
          submittedBy: data.submittedBy,
          category: data.category,
          subject: data.subject,
          body: data.body,
          status: 'open',
          resolutionNote: null,
          handledBy: null,
          handledAt: null,
          pinExpiresAt: data.pinExpiresAt ?? null,
          createdAt: new Date('2026-11-25T09:30:00Z'),
          updatedAt: new Date('2026-11-25T09:30:00Z'),
          submitter: {
            id: data.submittedBy,
            displayName: 'Notice Author',
            email: 'notice@bistech.io',
          },
          handler: null,
          _count: { stickyNotes: 0 },
        };
        storedNotices.push(row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = storedNotices.find((r) => r.id === where.id)!;
        Object.assign(row, data, {
          handler: { id: ADMIN_USER_ID, displayName: 'BisTech Admin' },
          updatedAt: new Date('2026-11-25T10:00:00Z'),
        });
        return row;
      }),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        storedNotices = storedNotices.filter((r) => r.id !== where.id);
        storedStickyNotes = storedStickyNotes.filter((c) => c.noticeId !== where.id);
        return { id: where.id };
      }),
    };

    const boardOpinionOps = {
      count: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        filterOpinions(where).length,
      ),
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        filterOpinions(where),
      ),
      findFirst: vi.fn(
        async ({ where }: { where: { id: string; organizationId: string } }) =>
          storedOpinions.find(
            (r) => r.id === where.id && r.organizationId === where.organizationId,
          ) ?? null,
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          id: '77777777-7777-4777-8777-777777777772',
          organizationId: data.organizationId,
          submittedBy: data.submittedBy,
          kind: data.kind,
          category: data.category,
          subject: data.subject,
          body: data.body,
          status: 'open',
          resolutionNote: null,
          handledBy: null,
          handledAt: null,
          createdAt: new Date('2026-11-25T09:00:00Z'),
          updatedAt: new Date('2026-11-25T09:00:00Z'),
          submitter: {
            id: data.submittedBy,
            displayName: 'Test Author',
            email: 'author@bistech.io',
          },
          handler: null,
          _count: { stickyNotes: 0 },
        };
        storedOpinions.push(row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = storedOpinions.find((r) => r.id === where.id)!;
        Object.assign(row, data, {
          handler: { id: ADMIN_USER_ID, displayName: 'BisTech Admin' },
          updatedAt: new Date('2026-11-25T10:00:00Z'),
        });
        return row;
      }),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        storedOpinions = storedOpinions.filter((r) => r.id !== where.id);
        storedStickyNotes = storedStickyNotes.filter((c) => c.opinionId !== where.id);
        return { id: where.id };
      }),
    };

    const boardStickyNoteOps = {
      count: vi.fn(
        async ({
          where,
        }: {
          where: { organizationId: string; noticeId?: string; opinionId?: string };
        }) => filterStickyNotes(where).length,
      ),
      findMany: vi.fn(
        async ({
          where,
        }: {
          where: { organizationId: string; noticeId?: string; opinionId?: string };
        }) => filterStickyNotes(where),
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const note = {
          id: '88888888-8888-4888-8888-888888888888',
          organizationId: data.organizationId,
          noticeId: data.noticeId ?? null,
          opinionId: data.opinionId ?? null,
          authorUserId: data.authorUserId,
          body: data.body,
          createdAt: new Date('2026-11-25T11:00:00Z'),
          updatedAt: new Date('2026-11-25T11:00:00Z'),
          author: {
            id: data.authorUserId,
            displayName: 'Commenter',
            email: 'commenter@bistech.io',
          },
        };
        storedStickyNotes.push(note);
        return note;
      }),
      findFirst: vi.fn(
        async ({
          where,
        }: {
          where: {
            id: string;
            organizationId: string;
            OR?: Array<{ noticeId?: string; opinionId?: string }>;
          };
        }) =>
          storedStickyNotes.find(
            (c) =>
              c.id === where.id &&
              c.organizationId === where.organizationId &&
              (!where.OR ||
                where.OR.some(
                  (clause) =>
                    (clause.noticeId && c.noticeId === clause.noticeId) ||
                    (clause.opinionId && c.opinionId === clause.opinionId),
                )),
          ) ?? null,
      ),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const note = storedStickyNotes.find((c) => c.id === where.id)!;
        Object.assign(note, data, {
          updatedAt: new Date('2026-11-25T11:30:00Z'),
        });
        return note;
      }),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        storedStickyNotes = storedStickyNotes.filter((c) => c.id !== where.id);
        return { id: where.id };
      }),
    };

    const prismaMock = {
      idempotencyKey: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
      boardNotice: boardNoticeOps,
      boardOpinion: boardOpinionOps,
      boardStickyNote: boardStickyNoteOps,
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          boardNotice: boardNoticeOps,
          boardOpinion: boardOpinionOps,
          boardStickyNote: boardStickyNoteOps,
          auditLog: { create: vi.fn().mockResolvedValue({}) },
          idempotencyKey: { create: vi.fn().mockResolvedValue({}) },
        }),
      ),
    };

    const mockGuard: CanActivate = {
      canActivate(ctx: ExecutionContext) {
        const req = ctx.switchToHttp().getRequest();
        const roleHeader = (req.headers['x-test-role'] as string) || 'employee';
        req.user = USERS_BY_ROLE[roleHeader] ?? USERS_BY_ROLE.employee;
        return true;
      },
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [FeedbackController],
      providers: [
        FeedbackService,
        { provide: PrismaService, useValue: prismaMock },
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

  it('POST /api/v1/feedback creates an opinion and rejects invalid payloads with 400', async () => {
    const badRes = await request(app.getHttpServer())
      .post('/api/v1/feedback')
      .set('x-test-role', 'employee')
      .send({ kind: 'issue', subject: 'Hi', body: 'short' })
      .expect(400);

    expect(badRes.body.success).toBe(false);
    expect(badRes.body.error.code).toBe('VALIDATION_ERROR');

    const okRes = await request(app.getHttpServer())
      .post('/api/v1/feedback')
      .set('x-test-role', 'other_dept_head')
      .send({
        kind: 'suggestion',
        category: 'general',
        subject: 'Add dual monitors',
        body: 'Dual monitors would improve productivity for frontend and QA teams.',
      })
      .expect(201);

    expect(okRes.body.success).toBe(true);
    expect(okRes.body.data.isNotice).toBe(false);
    expect(okRes.body.data.kind).toBe('suggestion');
    expect(okRes.body.data.submitter.displayName).toBe('Test Author');
  });

  it('GET /api/v1/feedback and GET /api/v1/feedback/:id return company-wide items with author details', async () => {
    const listRes = await request(app.getHttpServer())
      .get('/api/v1/feedback?kind=issue')
      .set('x-test-role', 'employee')
      .expect(200);

    expect(listRes.body.success).toBe(true);
    expect(listRes.body.data).toHaveLength(1);
    expect(listRes.body.data[0].submitter.displayName).toBe('Ashikur Rahman');
    expect(listRes.body.meta.total).toBe(1);

    const detailRes = await request(app.getHttpServer())
      .get(`/api/v1/feedback/${OPINION_ID}`)
      .set('x-test-role', 'hr_manager')
      .expect(200);

    expect(detailRes.body.success).toBe(true);
    expect(detailRes.body.data.id).toBe(OPINION_ID);

    await request(app.getHttpServer())
      .get('/api/v1/feedback/not-a-uuid')
      .expect(400);
  });

  it('PATCH /api/v1/feedback/:id allows super_admin (200) and rejects employee (403)', async () => {
    await request(app.getHttpServer())
      .patch(`/api/v1/feedback/${OPINION_ID}`)
      .set('x-test-role', 'employee')
      .send({ status: 'resolved' })
      .expect(403);

    const okRes = await request(app.getHttpServer())
      .patch(`/api/v1/feedback/${OPINION_ID}`)
      .set('x-test-role', 'super_admin')
      .send({ status: 'resolved', resolutionNote: 'Router replaced' })
      .expect(200);

    expect(okRes.body.success).toBe(true);
    expect(okRes.body.data.status).toBe('resolved');
  });

  it('DELETE /api/v1/feedback/:id allows creator, super_admin, and hr_manager, and rejects non-creator dept_head (403)', async () => {
    await request(app.getHttpServer())
      .delete(`/api/v1/feedback/${OPINION_ID}`)
      .set('x-test-role', 'other_dept_head')
      .expect(403);

    const delRes = await request(app.getHttpServer())
      .delete(`/api/v1/feedback/${OPINION_ID}`)
      .set('x-test-role', 'hr_manager')
      .expect(200);

    expect(delRes.body.success).toBe(true);
    expect(delRes.body.data.id).toBe(OPINION_ID);

    await request(app.getHttpServer())
      .get(`/api/v1/feedback/${OPINION_ID}`)
      .set('x-test-role', 'employee')
      .expect(404);
  });

  it('POST, GET, PATCH, DELETE /api/v1/feedback/:id/comments work end-to-end with boardStickyNote', async () => {
    await request(app.getHttpServer())
      .post(`/api/v1/feedback/${OPINION_ID}/comments`)
      .set('x-test-role', 'employee')
      .send({ body: '' })
      .expect(400);

    const createRes = await request(app.getHttpServer())
      .post(`/api/v1/feedback/${OPINION_ID}/comments`)
      .set('x-test-role', 'employee')
      .send({ body: 'Confirmed on 3rd floor as well.' })
      .expect(201);

    const commentId = createRes.body.data.id as string;
    expect(createRes.body.success).toBe(true);
    expect(createRes.body.data.body).toBe('Confirmed on 3rd floor as well.');

    const listRes = await request(app.getHttpServer())
      .get(`/api/v1/feedback/${OPINION_ID}/comments`)
      .set('x-test-role', 'other_dept_head')
      .expect(200);

    expect(listRes.body.data).toHaveLength(1);
    expect(listRes.body.meta.total).toBe(1);

    await request(app.getHttpServer())
      .patch(`/api/v1/feedback/${OPINION_ID}/comments/${commentId}`)
      .set('x-test-role', 'other_dept_head')
      .send({ body: 'Unauthorized edit' })
      .expect(403);

    const patchRes = await request(app.getHttpServer())
      .patch(`/api/v1/feedback/${OPINION_ID}/comments/${commentId}`)
      .set('x-test-role', 'employee')
      .send({ body: 'Updated: fixed after router restart.' })
      .expect(200);

    expect(patchRes.body.data.body).toBe('Updated: fixed after router restart.');

    await request(app.getHttpServer())
      .delete(`/api/v1/feedback/${OPINION_ID}/comments/${commentId}`)
      .set('x-test-role', 'other_dept_head')
      .expect(403);

    const delRes = await request(app.getHttpServer())
      .delete(`/api/v1/feedback/${OPINION_ID}/comments/${commentId}`)
      .set('x-test-role', 'hr_manager')
      .expect(200);

    expect(delRes.body.data.id).toBe(commentId);
  });

  it('enforces notice permissions, validates pinExpiresAt, and permanently deletes expired notices', async () => {
    const futureExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const pastExpiry = new Date(Date.now() - 60 * 1000).toISOString();

    // Rejects pinExpiresAt on regular opinions
    await request(app.getHttpServer())
      .post('/api/v1/feedback')
      .set('x-test-role', 'employee')
      .send({
        isNotice: false,
        subject: 'Opinion with expiry should fail',
        body: 'Opinions should not accept a pin timeout timestamp.',
        pinExpiresAt: futureExpiry,
      })
      .expect(400);

    // Rejects past pinExpiresAt on notices
    await request(app.getHttpServer())
      .post('/api/v1/feedback')
      .set('x-test-role', 'other_dept_head')
      .send({
        isNotice: true,
        subject: 'Already expired notice',
        body: 'Past expiry timestamp should be rejected by validation.',
        pinExpiresAt: pastExpiry,
      })
      .expect(400);

    // Rejects regular employee posting notice
    await request(app.getHttpServer())
      .post('/api/v1/feedback')
      .set('x-test-role', 'employee')
      .send({
        isNotice: true,
        subject: 'Unauthorized employee notice',
        body: 'Employees should not be allowed to pin official notices.',
      })
      .expect(403);

    // Creates timed notice in board_notices
    const noticeRes = await request(app.getHttpServer())
      .post('/api/v1/feedback')
      .set('x-test-role', 'other_dept_head')
      .send({
        isNotice: true,
        category: 'general',
        subject: 'Townhall Meeting Friday 4PM',
        body: 'All teams please join the Q4 townhall meeting in the main hall.',
        pinExpiresAt: futureExpiry,
      })
      .expect(201);

    expect(noticeRes.body.data.isNotice).toBe(true);
    expect(noticeRes.body.data.pinExpiresAt).toBe(futureExpiry);

    const noticesOnly = await request(app.getHttpServer())
      .get('/api/v1/feedback?isNotice=true')
      .set('x-test-role', 'employee')
      .expect(200);

    expect(noticesOnly.body.data).toHaveLength(1);
    expect(noticesOnly.body.data[0].isNotice).toBe(true);

    // Simulate expiry passing -> GET permanently removes the expired notice from board_notices
    storedNotices[0].pinExpiresAt = new Date(Date.now() - 1000);

    const afterExpiry = await request(app.getHttpServer())
      .get('/api/v1/feedback?isNotice=true')
      .set('x-test-role', 'employee')
      .expect(200);

    expect(afterExpiry.body.data).toHaveLength(0);
    expect(storedNotices).toHaveLength(0);
  });
});
