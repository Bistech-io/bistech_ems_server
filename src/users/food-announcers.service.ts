import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import { hasPermission } from '../auth/permission.utils.js';
import { FOOD_ANNOUNCER_ROLE_NAME } from '../auth/role.utils.js';
import { PrismaService } from '../database/prisma.service.js';

@Injectable()
export class FoodAnnouncersService {
  constructor(private readonly prisma: PrismaService) {}

  private assertCanManage(caller: AuthenticatedUser): void {
    if (!hasPermission(caller, 'user.manage', 'org')) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Only administrators can manage the Food Announcer role',
      });
    }
  }

  async assign(userId: string, caller: AuthenticatedUser) {
    this.assertCanManage(caller);

    const orgId = caller.organizationId;

    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findFirst({
        where: {
          organizationId: orgId,
          id: userId,
          accountStatus: 'active',
          employee: { is: { employmentStatus: 'active' } },
        },
        select: {
          id: true,
          username: true,
          email: true,
          displayName: true,
          accountStatus: true,
          userRoles: { select: { role: { select: { name: true } } } },
        },
      });

      if (!user) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Active employee not found',
        });
      }

      // Created on first use, so existing organizations need no re-seed. It carries no
      // permissions: holding it only allows posting food announcements.
      const role = await tx.role.upsert({
        where: {
          organizationId_name: { organizationId: orgId, name: FOOD_ANNOUNCER_ROLE_NAME },
        },
        update: {},
        create: {
          organizationId: orgId,
          name: FOOD_ANNOUNCER_ROLE_NAME,
          description: 'Announces the office food menu on the public board',
          isSystem: true,
        },
        select: { id: true, isSystem: true },
      });

      if (!role.isSystem) {
        throw new ConflictException({
          code: 'CONFLICT',
          message: `A custom role named '${FOOD_ANNOUNCER_ROLE_NAME}' already exists. Delete it before assigning the Food Announcer role`,
        });
      }

      const { count } = await tx.userRole.createMany({
        data: [
          { organizationId: orgId, userId: user.id, roleId: role.id, assignedBy: caller.userId },
        ],
        skipDuplicates: true,
      });

      if (count > 0) {
        await tx.auditLog.create({
          data: {
            organizationId: orgId,
            actorUserId: caller.userId,
            action: 'food_announcer.assigned',
            entityType: 'user',
            entityId: user.id,
            metadata: { username: user.username },
          },
        });
      }

      const { userRoles, ...account } = user;
      return {
        ...account,
        roles: Array.from(
          new Set([...userRoles.map((ur) => ur.role.name), FOOD_ANNOUNCER_ROLE_NAME]),
        ),
      };
    });
  }

  async deactivate(userId: string, caller: AuthenticatedUser) {
    this.assertCanManage(caller);

    const orgId = caller.organizationId;

    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.userRole.deleteMany({
        where: {
          organizationId: orgId,
          userId,
          role: { name: FOOD_ANNOUNCER_ROLE_NAME, isSystem: true },
        },
      });

      if (count === 0) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'This user does not hold the Food Announcer role',
        });
      }

      await tx.auditLog.create({
        data: {
          organizationId: orgId,
          actorUserId: caller.userId,
          action: 'food_announcer.deactivated',
          entityType: 'user',
          entityId: userId,
        },
      });

      return { id: userId };
    });
  }
}
