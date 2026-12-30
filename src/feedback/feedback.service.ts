import { createHash } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import { hasPermission } from '../auth/permission.utils.js';
import { FOOD_ANNOUNCER_ROLE_NAME, isDepartmentHeadRole } from '../auth/role.utils.js';
import { PrismaService } from '../database/prisma.service.js';
import { runInBackground } from '../common/utils/background.util.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type {
  CreateFeedbackCommentDto,
  CreateFeedbackDto,
  ListFeedbackCommentsQueryDto,
  ListFeedbackQueryDto,
  UpdateFeedbackCommentDto,
  UpdateFeedbackDto,
} from './dto/feedback.dto.js';

type MappedBoardPost = {
  id: string;
  organizationId: string;
  isNotice: boolean;
  kind: string;
  category: string;
  subject: string;
  body: string;
  status: string;
  resolutionNote: string | null;
  pinExpiresAt: string | null;
  commentCount: number;
  submitter: { id: string; displayName: string; email: string };
  handler: { id: string; displayName: string } | null;
  handledAt: string | null;
  createdAt: string;
  updatedAt: string;
};

@Injectable()
export class FeedbackService {
  constructor(private readonly prisma: PrismaService) {}

  private hashPayload(payload: unknown): string {
    return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  }

  private canPostNotice(caller: AuthenticatedUser): boolean {
    return (
      caller.roles.includes('super_admin') ||
      caller.roles.includes('hr_manager') ||
      isDepartmentHeadRole(caller.roles) ||
      hasPermission(caller, 'feedback.manage', 'org')
    );
  }

  /** Expired notices are already filtered out of every read, so this never delays a response. */
  private async purgeExpiredNotices(organizationId: string, now: Date = new Date()): Promise<void> {
    await runInBackground('Expired notice purge', () =>
      this.prisma.boardNotice.deleteMany({
        where: {
          organizationId,
          pinExpiresAt: { lte: now },
        },
      }),
    );
  }

  private mapNotice(item: {
    id: string;
    organizationId: string;
    category: string;
    subject: string;
    body: string;
    status: string;
    resolutionNote: string | null;
    pinExpiresAt?: Date | null;
    handledAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
    submitter: { id: string; displayName: string; email: string };
    handler: { id: string; displayName: string } | null;
    _count?: { stickyNotes: number };
  }): MappedBoardPost {
    return {
      id: item.id,
      organizationId: item.organizationId,
      isNotice: true,
      kind: 'suggestion',
      category: item.category,
      subject: item.subject,
      body: item.body,
      status: item.status,
      resolutionNote: item.resolutionNote,
      pinExpiresAt: item.pinExpiresAt ? item.pinExpiresAt.toISOString() : null,
      commentCount: item._count?.stickyNotes ?? 0,
      submitter: item.submitter,
      handler: item.handler,
      handledAt: item.handledAt ? item.handledAt.toISOString() : null,
      createdAt: item.createdAt.toISOString(),
      updatedAt: item.updatedAt.toISOString(),
    };
  }

  private mapOpinion(item: {
    id: string;
    organizationId: string;
    kind: string;
    category: string;
    subject: string;
    body: string;
    status: string;
    resolutionNote: string | null;
    handledAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
    submitter: { id: string; displayName: string; email: string };
    handler: { id: string; displayName: string } | null;
    _count?: { stickyNotes: number };
  }): MappedBoardPost {
    return {
      id: item.id,
      organizationId: item.organizationId,
      isNotice: false,
      kind: item.kind,
      category: item.category,
      subject: item.subject,
      body: item.body,
      status: item.status,
      resolutionNote: item.resolutionNote,
      pinExpiresAt: null,
      commentCount: item._count?.stickyNotes ?? 0,
      submitter: item.submitter,
      handler: item.handler,
      handledAt: item.handledAt ? item.handledAt.toISOString() : null,
      createdAt: item.createdAt.toISOString(),
      updatedAt: item.updatedAt.toISOString(),
    };
  }

  private mapStickyNote(note: {
    id: string;
    noticeId: string | null;
    opinionId: string | null;
    body: string;
    createdAt: Date;
    updatedAt: Date;
    author: { id: string; displayName: string; email: string };
  }) {
    const parentId = note.noticeId ?? note.opinionId ?? '';
    return {
      id: note.id,
      feedbackId: parentId,
      noticeId: note.noticeId,
      opinionId: note.opinionId,
      body: note.body,
      author: note.author,
      createdAt: note.createdAt.toISOString(),
      updatedAt: note.updatedAt.toISOString(),
    };
  }

  private async resolveBoardParent(
    organizationId: string,
    postId: string,
    tx?: Pick<PrismaService, 'boardNotice' | 'boardOpinion'>,
  ): Promise<
    | { type: 'notice'; id: string; subject: string; submittedBy: string; pinExpiresAt: Date | null }
    | { type: 'opinion'; id: string; subject: string; submittedBy: string; kind: string }
    | null
  > {
    const db = tx ?? this.prisma;
    const now = new Date();

    const notice = await db.boardNotice.findFirst({
      where: { id: postId, organizationId },
      select: { id: true, subject: true, submittedBy: true, pinExpiresAt: true },
    });

    if (notice) {
      if (notice.pinExpiresAt && notice.pinExpiresAt <= now) {
        await db.boardNotice.delete({ where: { id: notice.id } });
        return null;
      }
      return {
        type: 'notice',
        id: notice.id,
        subject: notice.subject ?? 'Notice',
        submittedBy: notice.submittedBy,
        pinExpiresAt: notice.pinExpiresAt,
      };
    }

    const opinion = await db.boardOpinion.findFirst({
      where: { id: postId, organizationId },
      select: { id: true, subject: true, submittedBy: true, kind: true },
    });

    if (opinion) {
      return {
        type: 'opinion',
        id: opinion.id,
        subject: opinion.subject ?? 'Feedback',
        submittedBy: opinion.submittedBy,
        kind: opinion.kind,
      };
    }

    return null;
  }

  async createFeedback(
    dto: CreateFeedbackDto,
    caller: AuthenticatedUser,
    idempotencyKey?: string,
  ) {
    const isNotice = Boolean(dto.isNotice);
    const isFood = isNotice && dto.category === 'food';
    if (isFood && !caller.roles.includes(FOOD_ANNOUNCER_ROLE_NAME)) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Only the assigned Food Announcer can announce the food menu',
      });
    }
    if (isNotice && !isFood && !this.canPostNotice(caller)) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Only Super Admins, HR Managers, or Department Heads can post a notice',
      });
    }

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

      if (existingKey) {
        if (existingKey.requestHash !== requestHash) {
          throw new ConflictException({
            code: 'IDEMPOTENCY_CONFLICT',
            message: 'Idempotency-Key already used with a different request payload',
          });
        }
        return existingKey.responseBody;
      }
    }

    const pinExpiresAtDate =
      isNotice && dto.pinExpiresAt ? new Date(dto.pinExpiresAt) : null;

    return this.prisma.$transaction(async (tx) => {
      let responseData: MappedBoardPost;

      if (isNotice) {
        const created = await tx.boardNotice.create({
          data: {
            organizationId: orgId,
            submittedBy: caller.userId,
            category: dto.category,
            subject: dto.subject,
            body: dto.body,
            status: 'open',
            pinExpiresAt: pinExpiresAtDate,
          },
          include: {
            submitter: { select: { id: true, displayName: true, email: true } },
            handler: { select: { id: true, displayName: true } },
            _count: { select: { stickyNotes: true } },
          },
        });

        await tx.auditLog.create({
          data: {
            organizationId: orgId,
            actorUserId: caller.userId,
            action: 'board.notice_posted',
            entityType: 'board_notice',
            entityId: created.id,
            metadata: {
              isNotice: true,
              category: dto.category,
              pinExpiresAt: pinExpiresAtDate ? pinExpiresAtDate.toISOString() : null,
            },
          },
        });

        responseData = this.mapNotice(created);

        if (tx.user && typeof tx.user.findMany === 'function') {
          const activeUsers = await tx.user.findMany({
            where: {
              organizationId: orgId,
              accountStatus: 'active',
            },
            select: { id: true },
          });

          await NotificationsService.emitNotifications(tx, {
            organizationId: orgId,
            excludeUserId: caller.userId,
            events: activeUsers.map((u) => ({
              userId: u.id,
              type: 'board.notice.pinned',
              title: `${isFood ? 'Food menu announced' : 'New notice pinned'}: ${created.subject}`,
              body: dto.body.slice(0, 120),
              payload: {
                feedbackId: created.id,
                isNotice: true,
                category: created.category,
                href: `/board?postId=${created.id}`,
              },
              dedupeKey: `board.notice.pinned:${created.id}:${u.id}`,
            })),
          });
        }
      } else {
        const created = await tx.boardOpinion.create({
          data: {
            organizationId: orgId,
            submittedBy: caller.userId,
            kind: dto.kind ?? 'suggestion',
            category: dto.category,
            subject: dto.subject,
            body: dto.body,
            status: 'open',
          },
          include: {
            submitter: { select: { id: true, displayName: true, email: true } },
            handler: { select: { id: true, displayName: true } },
            _count: { select: { stickyNotes: true } },
          },
        });

        await tx.auditLog.create({
          data: {
            organizationId: orgId,
            actorUserId: caller.userId,
            action: 'feedback.submitted',
            entityType: 'board_opinion',
            entityId: created.id,
            metadata: {
              isNotice: false,
              kind: dto.kind ?? 'suggestion',
              category: dto.category,
            },
          },
        });

        responseData = this.mapOpinion(created);

        if (tx.user && typeof tx.user.findMany === 'function') {
          const moderators = await tx.user.findMany({
            where: {
              organizationId: orgId,
              accountStatus: 'active',
              userRoles: {
                some: {
                  role: {
                    OR: [
                      { name: { in: ['super_admin', 'hr_manager'] } },
                      {
                        rolePermissions: {
                          some: { permission: { key: 'feedback.manage' } },
                        },
                      },
                    ],
                  },
                },
              },
            },
            select: { id: true },
          });

          await NotificationsService.emitNotifications(tx, {
            organizationId: orgId,
            excludeUserId: caller.userId,
            events: moderators.map((u) => ({
              userId: u.id,
              type: 'board.opinion.submitted',
              title: `New ${created.kind}: ${created.subject}`,
              body: dto.body.slice(0, 120),
              payload: {
                feedbackId: created.id,
                isNotice: false,
                kind: created.kind,
                href: `/board?postId=${created.id}`,
              },
              dedupeKey: `board.opinion.submitted:${created.id}:${u.id}`,
            })),
          });
        }
      }

      if (idempotencyKey) {
        const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
        await tx.idempotencyKey.create({
          data: {
            organizationId: orgId,
            userId: caller.userId,
            key: idempotencyKey,
            requestHash,
            responseStatus: 201,
            responseBody: responseData as object,
            expiresAt,
          },
        });
      }

      return responseData;
    });
  }

  async listFeedback(caller: AuthenticatedUser, query: ListFeedbackQueryDto) {
    const orgId = caller.organizationId;
    const now = new Date();

    const purge = this.purgeExpiredNotices(orgId, now);

    const includeNotices =
      query.isNotice !== false && (!query.kind || query.kind === 'suggestion');
    const includeOpinions = query.isNotice !== true;

    const noticeWhere = {
      organizationId: orgId,
      ...(query.category ? { category: query.category } : {}),
      ...(query.status ? { status: query.status } : {}),
      OR: [{ pinExpiresAt: null }, { pinExpiresAt: { gt: now } }],
    };

    const opinionWhere = {
      organizationId: orgId,
      ...(query.kind ? { kind: query.kind } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(query.status ? { status: query.status } : {}),
    };

    const skip = (query.page - 1) * query.limit;

    const include = {
      submitter: { select: { id: true, displayName: true, email: true } },
      handler: { select: { id: true, displayName: true } },
      _count: { select: { stickyNotes: true } },
      ...(query.commentsLimit
        ? {
            stickyNotes: {
              orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
              take: query.commentsLimit,
              include: { author: { select: { id: true, displayName: true, email: true } } },
            },
          }
        : {}),
    };

    const findNotices = () =>
      this.prisma.boardNotice.findMany({
        where: noticeWhere,
        skip,
        take: query.limit,
        orderBy: { createdAt: 'desc' },
        include,
      });
    const findOpinions = (opinionSkip: number, take: number) =>
      this.prisma.boardOpinion.findMany({
        where: opinionWhere,
        skip: opinionSkip,
        take,
        orderBy: { createdAt: 'desc' },
        include,
      });

    // Notices are always ordered first (isNotice DESC, createdAt DESC), followed by opinions.
    // On page 1 the opinion offset is known (0), so everything can be fetched at once.
    const isFirstPage = skip === 0;
    const [noticeCount, opinionCount, noticeRows, firstPageOpinions] = await Promise.all([
      includeNotices ? this.prisma.boardNotice.count({ where: noticeWhere }) : 0,
      includeOpinions ? this.prisma.boardOpinion.count({ where: opinionWhere }) : 0,
      includeNotices ? findNotices() : [],
      includeOpinions && isFirstPage ? findOpinions(0, query.limit) : [],
    ]);

    await purge;

    const total = noticeCount + opinionCount;
    const remaining = query.limit - noticeRows.length;
    const opinionRows =
      isFirstPage || !includeOpinions || remaining <= 0
        ? firstPageOpinions.slice(0, Math.max(0, remaining))
        : await findOpinions(Math.max(0, skip - noticeCount), remaining);

    const withComments = (
      post: MappedBoardPost,
      row: { stickyNotes?: unknown },
    ) => {
      if (!query.commentsLimit) return post;
      // The conditional include above is not reflected in the inferred row type.
      const notes = (row.stickyNotes ?? []) as Parameters<FeedbackService['mapStickyNote']>[0][];
      return { ...post, comments: notes.map((note) => this.mapStickyNote(note)) };
    };

    const items = [
      ...noticeRows.map((row) => withComments(this.mapNotice(row), row)),
      ...opinionRows.map((row) => withComments(this.mapOpinion(row), row)),
    ];

    return {
      items,
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit),
      },
    };
  }

  async getFeedbackById(id: string, caller: AuthenticatedUser) {
    const now = new Date();
    const notice = await this.prisma.boardNotice.findFirst({
      where: {
        id,
        organizationId: caller.organizationId,
      },
      include: {
        submitter: { select: { id: true, displayName: true, email: true } },
        handler: { select: { id: true, displayName: true } },
        _count: { select: { stickyNotes: true } },
      },
    });

    if (notice) {
      if (notice.pinExpiresAt && notice.pinExpiresAt <= now) {
        await this.prisma.boardNotice.delete({ where: { id: notice.id } });
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Notice has expired and been removed',
        });
      }
      return this.mapNotice(notice);
    }

    const opinion = await this.prisma.boardOpinion.findFirst({
      where: {
        id,
        organizationId: caller.organizationId,
      },
      include: {
        submitter: { select: { id: true, displayName: true, email: true } },
        handler: { select: { id: true, displayName: true } },
        _count: { select: { stickyNotes: true } },
      },
    });

    if (!opinion) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Issue or suggestion not found',
      });
    }

    return this.mapOpinion(opinion);
  }

  async updateFeedback(
    id: string,
    dto: UpdateFeedbackDto,
    caller: AuthenticatedUser,
  ) {
    const canManageFeedback =
      caller.roles.includes('super_admin') ||
      (!caller.roles.includes('hr_manager') &&
        hasPermission(caller, 'feedback.manage', 'org'));
    if (!canManageFeedback) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'You do not have permission to update issue or suggestion status',
      });
    }

    return this.prisma.$transaction(async (tx) => {
      const parent = await this.resolveBoardParent(caller.organizationId, id, tx);

      if (!parent) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Issue or suggestion not found',
        });
      }

      const updateData = {
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.resolutionNote !== undefined
          ? { resolutionNote: dto.resolutionNote }
          : {}),
        handledBy: caller.userId,
        handledAt: new Date(),
      };

      if (parent.type === 'notice') {
        const updated = await tx.boardNotice.update({
          where: { id: parent.id },
          data: updateData,
          include: {
            submitter: { select: { id: true, displayName: true, email: true } },
            handler: { select: { id: true, displayName: true } },
            _count: { select: { stickyNotes: true } },
          },
        });

        await tx.auditLog.create({
          data: {
            organizationId: caller.organizationId,
            actorUserId: caller.userId,
            action: 'board.notice_updated',
            entityType: 'board_notice',
            entityId: updated.id,
            metadata: { status: updated.status },
          },
        });

        if (parent.submittedBy !== caller.userId && (dto.status !== undefined || dto.resolutionNote !== undefined)) {
          await NotificationsService.emitNotifications(tx, {
            organizationId: caller.organizationId,
            excludeUserId: caller.userId,
            events: [
              {
                userId: parent.submittedBy,
                type: 'board.opinion.status_changed',
                title: `Notice status updated (${updated.status.replace('_', ' ')}): ${updated.subject}`,
                body: dto.resolutionNote ?? null,
                payload: {
                  feedbackId: updated.id,
                  isNotice: true,
                  status: updated.status,
                  href: `/board?postId=${updated.id}`,
                },
                dedupeKey: `board.notice.status_changed:${updated.id}:${updated.status}:${Date.now()}`,
              },
            ],
          });
        }

        return this.mapNotice(updated);
      }

      const updated = await tx.boardOpinion.update({
        where: { id: parent.id },
        data: updateData,
        include: {
          submitter: { select: { id: true, displayName: true, email: true } },
          handler: { select: { id: true, displayName: true } },
          _count: { select: { stickyNotes: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId: caller.organizationId,
          actorUserId: caller.userId,
          action: 'feedback.updated',
          entityType: 'board_opinion',
          entityId: updated.id,
          metadata: { status: updated.status },
        },
      });

      if (parent.submittedBy !== caller.userId && (dto.status !== undefined || dto.resolutionNote !== undefined)) {
        await NotificationsService.emitNotifications(tx, {
          organizationId: caller.organizationId,
          excludeUserId: caller.userId,
          events: [
            {
              userId: parent.submittedBy,
              type: 'board.opinion.status_changed',
              title: `Feedback status updated (${updated.status.replace('_', ' ')}): ${updated.subject}`,
              body: dto.resolutionNote ?? null,
              payload: {
                feedbackId: updated.id,
                isNotice: false,
                status: updated.status,
                href: `/board?postId=${updated.id}`,
              },
              dedupeKey: `board.opinion.status_changed:${updated.id}:${updated.status}:${Date.now()}`,
            },
          ],
        });
      }

      return this.mapOpinion(updated);
    });
  }

  async deleteFeedback(id: string, caller: AuthenticatedUser) {
    const canManageFeedback = hasPermission(caller, 'feedback.manage', 'org');

    return this.prisma.$transaction(async (tx) => {
      const parent = await this.resolveBoardParent(caller.organizationId, id, tx);

      if (!parent) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Issue or suggestion not found',
        });
      }

      const isCreator = parent.submittedBy === caller.userId;
      if (!isCreator && !canManageFeedback) {
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message:
            'Only the creator, HR Managers, or Super Admins can delete an issue or suggestion',
        });
      }

      if (parent.type === 'notice') {
        await tx.boardNotice.delete({ where: { id: parent.id } });
        await tx.auditLog.create({
          data: {
            organizationId: caller.organizationId,
            actorUserId: caller.userId,
            action: 'board.notice_deleted',
            entityType: 'board_notice',
            entityId: parent.id,
            metadata: { submittedBy: parent.submittedBy },
          },
        });
      } else {
        await tx.boardOpinion.delete({ where: { id: parent.id } });
        await tx.auditLog.create({
          data: {
            organizationId: caller.organizationId,
            actorUserId: caller.userId,
            action: 'feedback.deleted',
            entityType: 'board_opinion',
            entityId: parent.id,
            metadata: {
              kind: parent.kind,
              submittedBy: parent.submittedBy,
            },
          },
        });
      }

      return { id: parent.id };
    });
  }

  async listComments(
    feedbackId: string,
    caller: AuthenticatedUser,
    query: ListFeedbackCommentsQueryDto,
  ) {
    const parent = await this.resolveBoardParent(caller.organizationId, feedbackId);

    if (!parent) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Issue or suggestion not found',
      });
    }

    const where =
      parent.type === 'notice'
        ? { organizationId: caller.organizationId, noticeId: parent.id }
        : { organizationId: caller.organizationId, opinionId: parent.id };
    const skip = (query.page - 1) * query.limit;

    const [total, rows] = await Promise.all([
      this.prisma.boardStickyNote.count({ where }),
      this.prisma.boardStickyNote.findMany({
        where,
        skip,
        take: query.limit,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        include: {
          author: { select: { id: true, displayName: true, email: true } },
        },
      }),
    ]);

    return {
      items: rows.map((row) => this.mapStickyNote(row)),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit),
      },
    };
  }

  async createComment(
    feedbackId: string,
    dto: CreateFeedbackCommentDto,
    caller: AuthenticatedUser,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const parent = await this.resolveBoardParent(caller.organizationId, feedbackId, tx);

      if (!parent) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Issue or suggestion not found',
        });
      }

      const note = await tx.boardStickyNote.create({
        data: {
          organizationId: caller.organizationId,
          ...(parent.type === 'notice'
            ? { noticeId: parent.id }
            : { opinionId: parent.id }),
          authorUserId: caller.userId,
          body: dto.body,
        },
        include: {
          author: { select: { id: true, displayName: true, email: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId: caller.organizationId,
          actorUserId: caller.userId,
          action: 'feedback.commented',
          entityType: 'board_sticky_note',
          entityId: note.id,
          metadata: {
            parentType: parent.type,
            feedbackId: parent.id,
          },
        },
      });

      const recipientUserIds = new Set<string>();
      if (parent.submittedBy !== caller.userId) {
        recipientUserIds.add(parent.submittedBy);
      }

      if (tx.boardStickyNote && typeof tx.boardStickyNote.findMany === 'function') {
        const priorNotes = await tx.boardStickyNote.findMany({
          where: {
            organizationId: caller.organizationId,
            ...(parent.type === 'notice'
              ? { noticeId: parent.id }
              : { opinionId: parent.id }),
          },
          select: { authorUserId: true },
        });
        for (const row of priorNotes) {
          if (row.authorUserId && row.authorUserId !== caller.userId) {
            recipientUserIds.add(row.authorUserId);
          }
        }
      }

      if (recipientUserIds.size > 0) {
        await NotificationsService.emitNotifications(tx, {
          organizationId: caller.organizationId,
          excludeUserId: caller.userId,
          events: Array.from(recipientUserIds).map((uid) => ({
            userId: uid,
            type: 'board.sticky_note.added',
            title: `New sticky note on: ${parent.subject}`,
            body: dto.body.slice(0, 120),
            payload: {
              feedbackId: parent.id,
              commentId: note.id,
              isNotice: parent.type === 'notice',
              href: `/board?postId=${parent.id}`,
            },
            dedupeKey: `board.sticky_note.added:${note.id}:${uid}`,
          })),
        });
      }

      return this.mapStickyNote(note);
    });
  }

  async updateComment(
    feedbackId: string,
    commentId: string,
    dto: UpdateFeedbackCommentDto,
    caller: AuthenticatedUser,
  ) {
    const canModerateFeedback =
      caller.roles.includes('super_admin') ||
      hasPermission(caller, 'feedback.manage', 'org');

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.boardStickyNote.findFirst({
        where: {
          id: commentId,
          organizationId: caller.organizationId,
          OR: [{ noticeId: feedbackId }, { opinionId: feedbackId }],
        },
      });

      if (!existing) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Comment not found',
        });
      }

      const isAuthor = existing.authorUserId === caller.userId;
      if (!isAuthor && !canModerateFeedback) {
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message: 'Only the comment author or Super Admins can edit this comment',
        });
      }

      const updated = await tx.boardStickyNote.update({
        where: { id: existing.id },
        data: { body: dto.body },
        include: {
          author: { select: { id: true, displayName: true, email: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId: caller.organizationId,
          actorUserId: caller.userId,
          action: 'feedback.comment_updated',
          entityType: 'board_sticky_note',
          entityId: updated.id,
          metadata: { feedbackId },
        },
      });

      return this.mapStickyNote(updated);
    });
  }

  async deleteComment(
    feedbackId: string,
    commentId: string,
    caller: AuthenticatedUser,
  ) {
    const canManageFeedback = hasPermission(caller, 'feedback.manage', 'org');

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.boardStickyNote.findFirst({
        where: {
          id: commentId,
          organizationId: caller.organizationId,
          OR: [{ noticeId: feedbackId }, { opinionId: feedbackId }],
        },
      });

      if (!existing) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Comment not found',
        });
      }

      const isAuthor = existing.authorUserId === caller.userId;
      if (!isAuthor && !canManageFeedback) {
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message:
            'Only the comment author, HR Managers, or Super Admins can delete this comment',
        });
      }

      await tx.boardStickyNote.delete({
        where: { id: existing.id },
      });

      await tx.auditLog.create({
        data: {
          organizationId: caller.organizationId,
          actorUserId: caller.userId,
          action: 'feedback.comment_deleted',
          entityType: 'board_sticky_note',
          entityId: existing.id,
          metadata: { feedbackId, authorUserId: existing.authorUserId },
        },
      });

      return { id: existing.id };
    });
  }
}
