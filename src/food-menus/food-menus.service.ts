import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { getOrgZonedParts } from '../attendance/absence.query.js';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import { hasPermission } from '../auth/permission.utils.js';
import { FOOD_ANNOUNCER_ROLE_NAME } from '../auth/role.utils.js';
import { PrismaService } from '../database/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type { CreateFoodMenuDto, UpdateFoodMenuDto } from './dto/food-menu.dto.js';
import { getFoodDishName } from './food-dishes.js';

/** Today and the next days that already have a menu. */
const MAX_LISTED_MENUS = 7;

const MENU_SELECT = {
  id: true,
  servingDate: true,
  updatedAt: true,
  announcer: { select: { id: true, displayName: true } },
  items: {
    select: { dish: true, customName: true, isMain: true },
    orderBy: { position: 'asc' },
  },
} satisfies Prisma.FoodMenuSelect;

type FoodMenuRow = Prisma.FoodMenuGetPayload<{ select: typeof MENU_SELECT }>;

export interface FoodMenuDto {
  id: string;
  /** YYYY-MM-DD */
  servingDate: string;
  announcer: { id: string; displayName: string };
  items: { dish: string; customName: string | null; isMain: boolean }[];
  updatedAt: string;
}

function toDateString(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function toFoodMenuDto(row: FoodMenuRow): FoodMenuDto {
  return {
    id: row.id,
    servingDate: toDateString(row.servingDate),
    announcer: row.announcer,
    items: row.items,
    updatedAt: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class FoodMenusService {
  constructor(private readonly prisma: PrismaService) {}

  private assertAnnouncer(caller: AuthenticatedUser): void {
    if (!caller.roles.includes(FOOD_ANNOUNCER_ROLE_NAME)) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Only the assigned Food Announcer can announce the food menu',
      });
    }
  }

  /** The current day at the office, as midnight UTC, which is how Prisma reads a DATE column. */
  private async getToday(organizationId: string): Promise<Date> {
    const organization = await this.prisma.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { timezone: true },
    });
    return new Date(getOrgZonedParts(new Date(), organization.timezone).dateStr);
  }

  private toItemRows(organizationId: string, items: CreateFoodMenuDto['items']) {
    return items.map((item, position) => ({ organizationId, position, ...item }));
  }

  private async findOrThrow(
    tx: Prisma.TransactionClient,
    organizationId: string,
    id: string,
  ): Promise<{ id: string; announcedBy: string; servingDate: Date }> {
    const menu = await tx.foodMenu.findFirst({
      where: { id, organizationId },
      select: { id: true, announcedBy: true, servingDate: true },
    });
    if (!menu) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Food menu not found' });
    }
    return menu;
  }

  async listCurrent(caller: AuthenticatedUser): Promise<{ today: string; menus: FoodMenuDto[] }> {
    const { organizationId } = caller;
    const today = await this.getToday(organizationId);

    const rows = await this.prisma.foodMenu.findMany({
      where: { organizationId, servingDate: { gte: today } },
      orderBy: { servingDate: 'asc' },
      take: MAX_LISTED_MENUS,
      select: MENU_SELECT,
    });

    return { today: toDateString(today), menus: rows.map(toFoodMenuDto) };
  }

  async create(dto: CreateFoodMenuDto, caller: AuthenticatedUser): Promise<FoodMenuDto> {
    this.assertAnnouncer(caller);

    const { organizationId, userId } = caller;
    const servingDate = new Date(dto.servingDate);
    const today = await this.getToday(organizationId);
    if (servingDate < today) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Validation failed',
        details: [{ field: 'servingDate', message: 'The date cannot be in the past' }],
      });
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        // The menu of a past day is never shown again, so it is deleted when the next one arrives.
        await tx.foodMenu.deleteMany({ where: { organizationId, servingDate: { lt: today } } });

        const menu = await tx.foodMenu.create({
          data: { organizationId, servingDate, announcedBy: userId },
          select: { id: true },
        });
        await tx.foodMenuItem.createMany({
          data: this.toItemRows(organizationId, dto.items).map((item) => ({
            ...item,
            menuId: menu.id,
          })),
        });

        await tx.auditLog.create({
          data: {
            organizationId,
            actorUserId: userId,
            action: 'food_menu.announced',
            entityType: 'food_menu',
            entityId: menu.id,
            metadata: { servingDate: dto.servingDate, dishes: dto.items.map((item) => item.dish) },
          },
        });

        const activeUsers = await tx.user.findMany({
          where: { organizationId, accountStatus: 'active' },
          select: { id: true },
        });
        const dishNames = dto.items
          .map((item) => getFoodDishName({ dish: item.dish, customName: item.customName }))
          .join(', ');
        await NotificationsService.emitNotifications(tx, {
          organizationId,
          excludeUserId: userId,
          events: activeUsers.map((user) => ({
            userId: user.id,
            // The "board." prefix keeps each user's muted board notifications muted for food too.
            type: 'board.food_menu.announced',
            title: `Food menu announced for ${dto.servingDate.split('-').reverse().join('/')}`,
            body: dishNames.slice(0, 120),
            payload: { foodMenuId: menu.id, href: '/board' },
            dedupeKey: `board.food_menu.announced:${menu.id}:${user.id}`,
          })),
        });

        return toFoodMenuDto(
          await tx.foodMenu.findUniqueOrThrow({ where: { id: menu.id }, select: MENU_SELECT }),
        );
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'A menu is already announced for this date. Edit that menu instead',
        });
      }
      throw error;
    }
  }

  async update(
    id: string,
    dto: UpdateFoodMenuDto,
    caller: AuthenticatedUser,
  ): Promise<FoodMenuDto> {
    this.assertAnnouncer(caller);

    const { organizationId, userId } = caller;
    return this.prisma.$transaction(async (tx) => {
      const menu = await this.findOrThrow(tx, organizationId, id);

      // Updating the menu row first also locks it, so two edits at once cannot mix their dishes.
      await tx.foodMenu.update({ where: { id: menu.id }, data: { announcedBy: userId } });
      await tx.foodMenuItem.deleteMany({ where: { organizationId, menuId: menu.id } });
      await tx.foodMenuItem.createMany({
        data: this.toItemRows(organizationId, dto.items).map((item) => ({
          ...item,
          menuId: menu.id,
        })),
      });

      await tx.auditLog.create({
        data: {
          organizationId,
          actorUserId: userId,
          action: 'food_menu.updated',
          entityType: 'food_menu',
          entityId: menu.id,
          metadata: {
            servingDate: toDateString(menu.servingDate),
            dishes: dto.items.map((item) => item.dish),
          },
        },
      });

      return toFoodMenuDto(
        await tx.foodMenu.findUniqueOrThrow({ where: { id: menu.id }, select: MENU_SELECT }),
      );
    });
  }

  async remove(id: string, caller: AuthenticatedUser): Promise<{ id: string }> {
    if (!hasPermission(caller, 'feedback.manage', 'org')) this.assertAnnouncer(caller);

    const { organizationId, userId } = caller;
    return this.prisma.$transaction(async (tx) => {
      const menu = await this.findOrThrow(tx, organizationId, id);

      await tx.foodMenu.delete({ where: { id: menu.id } });
      await tx.auditLog.create({
        data: {
          organizationId,
          actorUserId: userId,
          action: 'food_menu.deleted',
          entityType: 'food_menu',
          entityId: menu.id,
          metadata: {
            servingDate: toDateString(menu.servingDate),
            announcedBy: menu.announcedBy,
          },
        },
      });

      return { id: menu.id };
    });
  }
}
