import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, it, expect, vi } from 'vitest';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import type { PrismaService } from '../database/prisma.service.js';
import { FeedbackService } from './feedback.service.js';

const ORG_ID = '11111111-1111-1111-1111-111111111111';
const USER_EMP_ID = '22222222-2222-2222-2222-222222222222';
const USER_ADMIN_ID = '33333333-3333-3333-3333-333333333333';
const OPINION_ID = '44444444-4444-4444-4444-444444444444';
const NOTICE_ID = '88888888-8888-4888-8888-888888888888';

const EMPLOYEE_CALLER: AuthenticatedUser = {
  userId: USER_EMP_ID,
  organizationId: ORG_ID,
  sessionId: 'sess-emp',
  roles: ['employee'],
};

const ADMIN_CALLER: AuthenticatedUser = {
  userId: USER_ADMIN_ID,
  organizationId: ORG_ID,
  sessionId: 'sess-admin',
  roles: ['super_admin'],
};

function makeOpinionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: OPINION_ID,
    organizationId: ORG_ID,
    submittedBy: USER_EMP_ID,
    kind: 'issue',
    category: 'workplace',
    subject: 'AC temperature in Zone B',
    body: 'The cooling in Zone B has been off since morning.',
    status: 'open',
    resolutionNote: null,
    handledBy: null,
    handledAt: null,
    createdAt: new Date('2026-11-25T08:00:00Z'),
    updatedAt: new Date('2026-11-25T08:00:00Z'),
    submitter: {
      id: USER_EMP_ID,
      displayName: 'Ashikur Rahman',
      email: 'ashik@bistech.io',
    },
    handler: null,
    _count: { stickyNotes: 0 },
    ...overrides,
  };
}

function makeNoticeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: NOTICE_ID,
    organizationId: ORG_ID,
    submittedBy: USER_ADMIN_ID,
    category: 'general',
    subject: 'Office Closed This Friday',
    body: 'All offices will be closed this Friday for annual maintenance.',
    status: 'open',
    resolutionNote: null,
    handledBy: null,
    handledAt: null,
    pinExpiresAt: null,
    createdAt: new Date('2026-11-25T09:00:00Z'),
    updatedAt: new Date('2026-11-25T09:00:00Z'),
    submitter: {
      id: USER_ADMIN_ID,
      displayName: 'BisTech Admin',
      email: 'admin@bistech.io',
    },
    handler: null,
    _count: { stickyNotes: 0 },
    ...overrides,
  };
}

describe('FeedbackService', () => {
  it('stores opinions in boardOpinion with audit log', async () => {
    const opinionCreateMock = vi.fn().mockResolvedValue(makeOpinionRow());
    const noticeCreateMock = vi.fn();
    const auditMock = vi.fn().mockResolvedValue({});
    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          boardOpinion: { create: opinionCreateMock },
          boardNotice: { create: noticeCreateMock },
          auditLog: { create: auditMock },
        }),
      ),
    } as unknown as PrismaService;

    const service = new FeedbackService(prisma);
    const result = await service.createFeedback(
      {
        isNotice: false,
        kind: 'issue',
        category: 'workplace',
        subject: 'AC temperature in Zone B',
        body: 'The cooling in Zone B has been off since morning.',
      },
      EMPLOYEE_CALLER,
    );

    expect(result).toMatchObject({
      id: OPINION_ID,
      organizationId: ORG_ID,
      isNotice: false,
      kind: 'issue',
      status: 'open',
      pinExpiresAt: null,
      submitter: {
        id: USER_EMP_ID,
        displayName: 'Ashikur Rahman',
        email: 'ashik@bistech.io',
      },
    });
    expect(opinionCreateMock).toHaveBeenCalledTimes(1);
    expect(noticeCreateMock).not.toHaveBeenCalled();
    expect(auditMock).toHaveBeenCalledTimes(1);
  });

  it('rejects reusing an Idempotency-Key with a different payload', async () => {
    const prisma = {
      idempotencyKey: {
        findUnique: vi.fn().mockResolvedValue({
          requestHash: 'different-hash',
          responseBody: {},
        }),
      },
    } as unknown as PrismaService;

    const service = new FeedbackService(prisma);

    await expect(
      service.createFeedback(
        {
          isNotice: false,
          kind: 'suggestion',
          category: 'general',
          subject: 'Add standing desks',
          body: 'Standing desks in the engineering area would help posture.',
        },
        EMPLOYEE_CALLER,
        'idem-key-1',
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('purges expired notices permanently before listing active notices and opinions', async () => {
    const deleteManyMock = vi.fn().mockResolvedValue({ count: 1 });
    const noticeCountMock = vi.fn().mockResolvedValue(1);
    const noticeFindManyMock = vi.fn().mockResolvedValue([
      makeNoticeRow({ pinExpiresAt: new Date('2027-01-01T00:00:00Z') }),
    ]);
    const opinionCountMock = vi.fn().mockResolvedValue(1);
    const opinionFindManyMock = vi.fn().mockResolvedValue([makeOpinionRow()]);

    const prisma = {
      boardNotice: {
        deleteMany: deleteManyMock,
        count: noticeCountMock,
        findMany: noticeFindManyMock,
      },
      boardOpinion: {
        count: opinionCountMock,
        findMany: opinionFindManyMock,
      },
    } as unknown as PrismaService;

    const service = new FeedbackService(prisma);
    const res = await service.listFeedback(EMPLOYEE_CALLER, {
      page: 1,
      limit: 20,
    });

    expect(deleteManyMock).toHaveBeenCalledWith({
      where: {
        organizationId: ORG_ID,
        pinExpiresAt: { lte: expect.any(Date) },
      },
    });
    expect(res.items).toHaveLength(2);
    expect(res.items[0].isNotice).toBe(true);
    expect(res.items[0].pinExpiresAt).toBe('2027-01-01T00:00:00.000Z');
    expect(res.items[1].isNotice).toBe(false);
    expect(res.items[1].submitter.displayName).toBe('Ashikur Rahman');
    expect(res.meta).toEqual({ page: 1, limit: 20, total: 2, totalPages: 1 });
  });

  it('deletes an expired notice permanently on getFeedbackById and throws 404', async () => {
    const deleteNoticeMock = vi.fn().mockResolvedValue({});
    const prisma = {
      boardNotice: {
        findFirst: vi
          .fn()
          .mockResolvedValue(makeNoticeRow({ pinExpiresAt: new Date('2020-01-01T00:00:00Z') })),
        delete: deleteNoticeMock,
      },
      boardOpinion: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
    } as unknown as PrismaService;

    const service = new FeedbackService(prisma);

    await expect(service.getFeedbackById(NOTICE_ID, EMPLOYEE_CALLER)).rejects.toThrow(
      NotFoundException,
    );
    expect(deleteNoticeMock).toHaveBeenCalledWith({ where: { id: NOTICE_ID } });
  });

  it('throws 404 NotFoundException when item is missing from both notice and opinion tables', async () => {
    const prisma = {
      boardNotice: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
      boardOpinion: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
    } as unknown as PrismaService;

    const service = new FeedbackService(prisma);

    await expect(service.getFeedbackById(OPINION_ID, EMPLOYEE_CALLER)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('allows super_admin to update status and rejects non-super_admin with 403', async () => {
    const updateMock = vi.fn().mockResolvedValue(
      makeOpinionRow({
        status: 'resolved',
        resolutionNote: 'Technician fixed the AC unit.',
        handledBy: USER_ADMIN_ID,
        handledAt: new Date('2026-11-25T10:00:00Z'),
        handler: { id: USER_ADMIN_ID, displayName: 'BisTech Admin' },
      }),
    );
    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          boardNotice: { findFirst: vi.fn().mockResolvedValue(null) },
          boardOpinion: {
            findFirst: vi.fn().mockResolvedValue(makeOpinionRow()),
            update: updateMock,
          },
          auditLog: { create: vi.fn().mockResolvedValue({}) },
        }),
      ),
    } as unknown as PrismaService;

    const service = new FeedbackService(prisma);

    await expect(
      service.updateFeedback(OPINION_ID, { status: 'resolved' }, EMPLOYEE_CALLER),
    ).rejects.toThrow(ForbiddenException);

    const updated = await service.updateFeedback(
      OPINION_ID,
      { status: 'resolved', resolutionNote: 'Technician fixed the AC unit.' },
      ADMIN_CALLER,
    );

    expect(updated.status).toBe('resolved');
    expect(updated.resolutionNote).toBe('Technician fixed the AC unit.');
  });

  it('allows creator, super_admin, and hr_manager to delete opinions, and rejects others with 403', async () => {
    const deleteMock = vi.fn().mockResolvedValue({});
    const auditMock = vi.fn().mockResolvedValue({});
    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          boardNotice: { findFirst: vi.fn().mockResolvedValue(null) },
          boardOpinion: {
            findFirst: vi.fn().mockResolvedValue(makeOpinionRow()),
            delete: deleteMock,
          },
          auditLog: { create: auditMock },
        }),
      ),
    } as unknown as PrismaService;

    const service = new FeedbackService(prisma);

    const otherUser: AuthenticatedUser = {
      userId: '55555555-5555-5555-5555-555555555555',
      organizationId: ORG_ID,
      sessionId: 'sess-other',
      roles: ['department_head'],
    };

    await expect(service.deleteFeedback(OPINION_ID, otherUser)).rejects.toThrow(
      ForbiddenException,
    );

    const hrCaller: AuthenticatedUser = {
      userId: '66666666-6666-6666-6666-666666666666',
      organizationId: ORG_ID,
      sessionId: 'sess-hr',
      roles: ['hr_manager'],
    };

    await expect(service.deleteFeedback(OPINION_ID, EMPLOYEE_CALLER)).resolves.toEqual({
      id: OPINION_ID,
    });
    await expect(service.deleteFeedback(OPINION_ID, ADMIN_CALLER)).resolves.toEqual({
      id: OPINION_ID,
    });
    await expect(service.deleteFeedback(OPINION_ID, hrCaller)).resolves.toEqual({
      id: OPINION_ID,
    });
    expect(deleteMock).toHaveBeenCalledTimes(3);
    expect(auditMock).toHaveBeenCalledTimes(3);
  });

  it('lists, creates, updates, and deletes small sticky notes in boardStickyNote with proper authorization', async () => {
    const noteId = '77777777-7777-4777-8777-777777777777';
    const noteRow = {
      id: noteId,
      organizationId: ORG_ID,
      noticeId: null,
      opinionId: OPINION_ID,
      authorUserId: USER_EMP_ID,
      body: 'We noticed the same issue on floor 2.',
      createdAt: new Date('2026-11-25T11:00:00Z'),
      updatedAt: new Date('2026-11-25T11:00:00Z'),
      author: {
        id: USER_EMP_ID,
        displayName: 'Ashikur Rahman',
        email: 'ashik@bistech.io',
      },
    };
    const otherUser: AuthenticatedUser = {
      userId: '55555555-5555-4555-8555-555555555555',
      organizationId: ORG_ID,
      sessionId: 'sess-other',
      roles: ['employee'],
    };

    const createStickyNoteMock = vi.fn().mockResolvedValue(noteRow);
    const prisma = {
      boardNotice: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
      boardOpinion: {
        findFirst: vi.fn().mockResolvedValue({
          id: OPINION_ID,
          submittedBy: USER_EMP_ID,
          kind: 'issue',
        }),
      },
      boardStickyNote: {
        count: vi.fn().mockResolvedValue(1),
        findMany: vi.fn().mockResolvedValue([noteRow]),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          boardNotice: { findFirst: vi.fn().mockResolvedValue(null) },
          boardOpinion: {
            findFirst: vi.fn().mockResolvedValue({
              id: OPINION_ID,
              submittedBy: USER_EMP_ID,
              kind: 'issue',
            }),
          },
          boardStickyNote: {
            create: createStickyNoteMock,
            findFirst: vi.fn().mockResolvedValue(noteRow),
            update: vi.fn().mockResolvedValue({ ...noteRow, body: 'Updated comment' }),
            delete: vi.fn().mockResolvedValue({ id: noteId }),
          },
          auditLog: { create: vi.fn().mockResolvedValue({}) },
        }),
      ),
    } as unknown as PrismaService;

    const service = new FeedbackService(prisma);

    const listRes = await service.listComments(OPINION_ID, otherUser, { page: 1, limit: 20 });
    expect(listRes.items).toHaveLength(1);
    expect(listRes.items[0].feedbackId).toBe(OPINION_ID);
    expect(listRes.items[0].author.displayName).toBe('Ashikur Rahman');

    const created = await service.createComment(
      OPINION_ID,
      { body: 'We noticed the same issue on floor 2.' },
      EMPLOYEE_CALLER,
    );
    expect(created.id).toBe(noteId);
    expect(createStickyNoteMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          opinionId: OPINION_ID,
          authorUserId: USER_EMP_ID,
        }),
      }),
    );

    await expect(
      service.updateComment(OPINION_ID, noteId, { body: 'Hijack' }, otherUser),
    ).rejects.toThrow(ForbiddenException);

    const updated = await service.updateComment(
      OPINION_ID,
      noteId,
      { body: 'Updated comment' },
      EMPLOYEE_CALLER,
    );
    expect(updated.body).toBe('Updated comment');

    await expect(
      service.deleteComment(OPINION_ID, noteId, otherUser),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.deleteComment(OPINION_ID, noteId, EMPLOYEE_CALLER),
    ).resolves.toEqual({ id: noteId });
  });

  it('lets only the Food Announcer post food, expiring at the end of its serving date', async () => {
    const create = vi.fn().mockResolvedValue(makeNoticeRow({ category: 'food' }));
    const service = new FeedbackService({
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({ boardNotice: { create }, auditLog: { create: vi.fn() } }),
      ),
    } as unknown as PrismaService);
    const food = {
      isNotice: true,
      kind: 'suggestion' as const,
      category: 'food' as const,
      subject: "Today's Lunch",
      body: 'Rice, chicken curry and dal',
      pinExpiresAt: '2027-01-15T18:00:00.000Z',
    };
    const announcer = { ...EMPLOYEE_CALLER, roles: ['employee', 'food_announcer'] };

    await expect(service.createFeedback(food, EMPLOYEE_CALLER)).rejects.toThrow(ForbiddenException);
    await expect(service.createFeedback(food, ADMIN_CALLER)).rejects.toThrow(ForbiddenException);
    await expect(
      service.createFeedback({ ...food, category: 'general' }, announcer),
    ).rejects.toThrow(ForbiddenException);
    expect(create).not.toHaveBeenCalled();

    await expect(service.createFeedback(food, announcer)).resolves.toMatchObject({
      isNotice: true,
      category: 'food',
    });
    expect(create.mock.calls[0][0].data.pinExpiresAt).toEqual(new Date(food.pinExpiresAt));
  });

  it('stores notices with pinExpiresAt in boardNotice and rejects regular employees with 403', async () => {
    const expiresIso = '2027-01-15T12:00:00.000Z';
    const noticeCreateMock = vi
      .fn()
      .mockResolvedValue(makeNoticeRow({ pinExpiresAt: new Date(expiresIso) }));
    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          boardNotice: { create: noticeCreateMock },
          auditLog: { create: vi.fn().mockResolvedValue({}) },
        }),
      ),
    } as unknown as PrismaService;

    const service = new FeedbackService(prisma);
    const noticeDto = {
      isNotice: true,
      kind: 'suggestion' as const,
      category: 'general' as const,
      subject: 'Office Closed This Friday',
      body: 'All offices will be closed this Friday for annual maintenance.',
      pinExpiresAt: expiresIso,
    };

    await expect(service.createFeedback(noticeDto, EMPLOYEE_CALLER)).rejects.toThrow(
      ForbiddenException,
    );

    const hrCaller: AuthenticatedUser = {
      userId: '55555555-5555-5555-5555-555555555555',
      organizationId: ORG_ID,
      sessionId: 'sess-hr',
      roles: ['hr_manager'],
    };
    const deptHeadCaller: AuthenticatedUser = {
      userId: '66666666-6666-6666-6666-666666666666',
      organizationId: ORG_ID,
      sessionId: 'sess-head',
      roles: ['dept_head'],
    };

    const resAdmin = await service.createFeedback(noticeDto, ADMIN_CALLER);
    expect(resAdmin).toMatchObject({
      isNotice: true,
      pinExpiresAt: expiresIso,
    });
    await expect(service.createFeedback(noticeDto, hrCaller)).resolves.toMatchObject({
      isNotice: true,
      pinExpiresAt: expiresIso,
    });
    await expect(service.createFeedback(noticeDto, deptHeadCaller)).resolves.toMatchObject({
      isNotice: true,
      pinExpiresAt: expiresIso,
    });
    expect(noticeCreateMock).toHaveBeenCalledTimes(3);
  });

  it('emits board.notice.pinned, board.opinion.submitted, board.opinion.status_changed, and board.sticky_note.added notifications', async () => {
    const createManyNotifs = vi.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          boardNotice: {
            create: vi.fn().mockResolvedValue(makeNoticeRow()),
            findFirst: vi.fn().mockResolvedValue({
              id: OPINION_ID,
              subject: 'AC temperature in Zone B',
              submittedBy: USER_EMP_ID,
              pinExpiresAt: null,
            }),
            update: vi.fn().mockResolvedValue(makeNoticeRow({ status: 'resolved' })),
          },
          boardOpinion: {
            create: vi.fn().mockResolvedValue(makeOpinionRow()),
            findFirst: vi.fn().mockResolvedValue({
              id: OPINION_ID,
              subject: 'AC temperature in Zone B',
              submittedBy: USER_EMP_ID,
              kind: 'issue',
            }),
            update: vi.fn().mockResolvedValue(
              makeOpinionRow({ status: 'resolved', resolutionNote: 'Fixed HVAC' }),
            ),
          },
          boardStickyNote: {
            create: vi.fn().mockResolvedValue({
              id: 'note-1',
              noticeId: null,
              opinionId: OPINION_ID,
              body: 'Thanks for flagging!',
              createdAt: new Date('2026-12-10T09:00:00Z'),
              updatedAt: new Date('2026-12-10T09:00:00Z'),
              author: { id: USER_ADMIN_ID, displayName: 'BisTech Admin', email: 'admin@bistech.io' },
            }),
            findMany: vi.fn().mockResolvedValue([{ authorUserId: 'peer-user-1' }]),
          },
          user: {
            findMany: vi.fn().mockResolvedValue([
              { id: USER_EMP_ID },
              { id: USER_ADMIN_ID },
            ]),
          },
          notification: { createMany: createManyNotifs },
          auditLog: { create: vi.fn().mockResolvedValue({}) },
        }),
      ),
    } as unknown as PrismaService;

    const service = new FeedbackService(prisma);

    // 1. Notice pinned -> notifies employee (excludes posting admin)
    await service.createFeedback(
      {
        isNotice: true,
        category: 'general',
        subject: 'Office Closed This Friday',
        body: 'Maintenance closure.',
      },
      ADMIN_CALLER,
    );
    expect(createManyNotifs).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        data: [
          expect.objectContaining({
            userId: USER_EMP_ID,
            type: 'board.notice.pinned',
          }),
        ],
      }),
    );

    // 2. Opinion submitted -> notifies moderators (excludes submitting employee)
    await service.createFeedback(
      {
        isNotice: false,
        kind: 'issue',
        category: 'workplace',
        subject: 'AC temperature in Zone B',
        body: 'Warm air only.',
      },
      EMPLOYEE_CALLER,
    );
    expect(createManyNotifs).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: [
          expect.objectContaining({
            userId: USER_ADMIN_ID,
            type: 'board.opinion.submitted',
          }),
        ],
      }),
    );

    // 3. Sticky note added on opinion -> notifies submitter + prior commenter (excludes author)
    await service.createComment(OPINION_ID, { body: 'Thanks for flagging!' }, ADMIN_CALLER);
    expect(createManyNotifs).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        data: expect.arrayContaining([
          expect.objectContaining({
            userId: USER_EMP_ID,
            type: 'board.sticky_note.added',
          }),
          expect.objectContaining({
            userId: 'peer-user-1',
            type: 'board.sticky_note.added',
          }),
        ]),
      }),
    );

    // 4. Opinion status updated -> notifies submitter
    const txOpinionOnly = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          boardNotice: { findFirst: vi.fn().mockResolvedValue(null) },
          boardOpinion: {
            findFirst: vi.fn().mockResolvedValue({
              id: OPINION_ID,
              subject: 'AC temperature in Zone B',
              submittedBy: USER_EMP_ID,
              kind: 'issue',
            }),
            update: vi.fn().mockResolvedValue(
              makeOpinionRow({ status: 'resolved', resolutionNote: 'Fixed HVAC' }),
            ),
          },
          notification: { createMany: createManyNotifs },
          auditLog: { create: vi.fn().mockResolvedValue({}) },
        }),
      ),
    } as unknown as PrismaService;
    const service2 = new FeedbackService(txOpinionOnly);
    await service2.updateFeedback(
      OPINION_ID,
      { status: 'resolved', resolutionNote: 'Fixed HVAC' },
      ADMIN_CALLER,
    );
    expect(createManyNotifs).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            userId: USER_EMP_ID,
            type: 'board.opinion.status_changed',
          }),
        ],
      }),
    );
  });

  it('embeds comments only when commentsLimit is requested', async () => {
    const note = {
      id: 'note-1',
      noticeId: null,
      opinionId: OPINION_ID,
      body: 'Facilities are on it.',
      createdAt: new Date('2026-11-25T10:00:00Z'),
      updatedAt: new Date('2026-11-25T10:00:00Z'),
      author: { id: USER_ADMIN_ID, displayName: 'BisTech Admin', email: 'admin@bistech.io' },
    };
    const findOpinions = vi
      .fn()
      .mockResolvedValue([makeOpinionRow({ stickyNotes: [note], _count: { stickyNotes: 1 } })]);
    const prisma = {
      boardNotice: {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        count: vi.fn().mockResolvedValue(0),
        findMany: vi.fn().mockResolvedValue([]),
      },
      boardOpinion: { count: vi.fn().mockResolvedValue(1), findMany: findOpinions },
    } as unknown as PrismaService;
    const service = new FeedbackService(prisma);

    const plain = await service.listFeedback(EMPLOYEE_CALLER, { page: 1, limit: 20 });
    expect(plain.items[0]).not.toHaveProperty('comments');
    expect(findOpinions.mock.calls[0][0].include).not.toHaveProperty('stickyNotes');

    const withComments = await service.listFeedback(EMPLOYEE_CALLER, {
      page: 1,
      limit: 20,
      commentsLimit: 5,
    });
    expect(withComments.items[0]).toMatchObject({
      commentCount: 1,
      comments: [{ id: 'note-1', feedbackId: OPINION_ID, body: 'Facilities are on it.' }],
    });
    expect(findOpinions.mock.calls[1][0].include.stickyNotes.take).toBe(5);
  });

  it('continues with opinions after the notices when paging past the first page', async () => {
    const findOpinions = vi.fn().mockResolvedValue([makeOpinionRow()]);
    const prisma = {
      boardNotice: {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        count: vi.fn().mockResolvedValue(3),
        findMany: vi.fn().mockResolvedValue([makeNoticeRow()]),
      },
      boardOpinion: { count: vi.fn().mockResolvedValue(4), findMany: findOpinions },
    } as unknown as PrismaService;

    const res = await new FeedbackService(prisma).listFeedback(EMPLOYEE_CALLER, {
      page: 2,
      limit: 2,
    });

    // Page 2 holds notice #3 and opinion #1.
    expect(res.items.map((item) => item.isNotice)).toEqual([true, false]);
    expect(findOpinions).toHaveBeenCalledTimes(1);
    expect(findOpinions.mock.calls[0][0]).toMatchObject({ skip: 0, take: 1 });
    expect(res.meta.total).toBe(7);
  });
});
