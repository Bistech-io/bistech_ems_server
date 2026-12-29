import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as argon2 from 'argon2';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import { GUEST_PERMISSIONS, hasPermission } from '../auth/permission.utils.js';
import { GUEST_ROLE_NAME } from '../auth/role.utils.js';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateGuestAccountDto } from './dto/guest-account.dto.js';

function isUniqueConstraintError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

@Injectable()
export class GuestAccountsService {
  constructor(private readonly prisma: PrismaService) {}

  private assertCanManageGuests(caller: AuthenticatedUser): void {
    if (!hasPermission(caller, 'user.manage', 'org')) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Only administrators can manage guest accounts',
      });
    }
  }

  async createGuest(dto: CreateGuestAccountDto, caller: AuthenticatedUser) {
    this.assertCanManageGuests(caller);

    const orgId = caller.organizationId;
    const passwordHash = await argon2.hash(dto.password, { type: argon2.argon2id });

    try {
      return await this.prisma.$transaction(async (tx) => {
        // Created on first use, so existing organizations need no re-seed.
        const role = await tx.role.upsert({
          where: {
            organizationId_name: { organizationId: orgId, name: GUEST_ROLE_NAME },
          },
          update: {},
          create: {
            organizationId: orgId,
            name: GUEST_ROLE_NAME,
            description: 'View-only access to the administrator screens',
            isSystem: true,
          },
          select: { id: true, isSystem: true },
        });

        if (!role.isSystem) {
          throw new ConflictException({
            code: 'CONFLICT',
            message: `A custom role named '${GUEST_ROLE_NAME}' already exists. Delete it before creating guest accounts`,
          });
        }

        const permissions = await tx.permission.findMany({
          where: { key: { in: Object.keys(GUEST_PERMISSIONS) } },
          select: { id: true, key: true },
        });
        await tx.rolePermission.createMany({
          data: permissions.map((p) => ({
            roleId: role.id,
            permissionId: p.id,
            scope: GUEST_PERMISSIONS[p.key],
          })),
          skipDuplicates: true,
        });

        const user = await tx.user.create({
          data: {
            organizationId: orgId,
            username: dto.username,
            email: dto.email,
            displayName: dto.displayName,
            passwordHash,
            accountStatus: 'active',
          },
          select: {
            id: true,
            username: true,
            email: true,
            displayName: true,
            accountStatus: true,
            createdAt: true,
          },
        });

        await tx.userRole.create({
          data: {
            organizationId: orgId,
            userId: user.id,
            roleId: role.id,
            assignedBy: caller.userId,
          },
        });

        await tx.auditLog.create({
          data: {
            organizationId: orgId,
            actorUserId: caller.userId,
            action: 'guest.created',
            entityType: 'user',
            entityId: user.id,
            metadata: { username: user.username },
          },
        });

        return { ...user, roles: [GUEST_ROLE_NAME] };
      });
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'An account with this username or email address already exists',
        });
      }
      throw err;
    }
  }

  /**
   * Removes a guest account for good. The user row itself stays, stripped of its sign-in details,
   * because append-only audit entries reference it and the runtime DB role cannot delete users.
   */
  async deleteGuest(guestId: string, caller: AuthenticatedUser) {
    this.assertCanManageGuests(caller);

    const orgId = caller.organizationId;

    return this.prisma.$transaction(async (tx) => {
      const guest = await tx.user.findFirst({
        where: {
          organizationId: orgId,
          id: guestId,
          userRoles: { some: { role: { name: GUEST_ROLE_NAME, isSystem: true } } },
        },
        select: { id: true, username: true },
      });

      if (!guest) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Guest account not found',
        });
      }

      const ownedByGuest = { organizationId: orgId, userId: guest.id };
      await tx.userSession.deleteMany({ where: ownedByGuest });
      await tx.authToken.deleteMany({ where: ownedByGuest });
      await tx.otpChallenge.deleteMany({ where: ownedByGuest });
      await tx.userRole.deleteMany({ where: ownedByGuest });

      // Renaming frees the username and email for reuse.
      await tx.user.update({
        where: { id: guest.id },
        data: {
          username: `deleted-guest-${guest.id}`,
          email: `deleted-guest-${guest.id}@deleted.invalid`,
          passwordHash: null,
          passwordResetTokenHash: null,
          passwordResetExpiresAt: null,
          accountStatus: 'disabled',
        },
        select: { id: true },
      });

      await tx.auditLog.create({
        data: {
          organizationId: orgId,
          actorUserId: caller.userId,
          action: 'guest.deleted',
          entityType: 'user',
          entityId: guest.id,
          metadata: { username: guest.username },
        },
      });

      return { id: guest.id };
    });
  }
}
