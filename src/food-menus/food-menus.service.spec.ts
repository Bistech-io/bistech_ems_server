import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import type { PrismaService } from '../database/prisma.service.js';
import { createFoodMenuSchema } from './dto/food-menu.dto.js';
import { FoodMenusService } from './food-menus.service.js';

const ORG_ID = '11111111-1111-1111-1111-111111111111';
const MENU_ID = '99999999-9999-4999-8999-999999999999';

function caller(...roles: string[]): AuthenticatedUser {
  return {
    userId: '22222222-2222-2222-2222-222222222222',
    organizationId: ORG_ID,
    sessionId: 'sess',
    roles,
  };
}

const ANNOUNCER = caller('employee', 'food_announcer');

const LUNCH = createFoodMenuSchema.parse({
  servingDate: '2026-12-31',
  items: [
    { dish: 'plain-rice' },
    { dish: 'goru-vuna', isMain: true },
    { dish: 'vorta-other', customName: 'শুঁটকি ভর্তা' },
  ],
});

function makeService() {
  const row = {
    id: MENU_ID,
    servingDate: new Date('2026-12-31'),
    updatedAt: new Date('2026-12-31T04:00:00Z'),
    announcer: { id: ANNOUNCER.userId, displayName: 'Nadia Rahman' },
    items: LUNCH.items,
  };
  const db = {
    organization: { findUniqueOrThrow: vi.fn().mockResolvedValue({ timezone: 'Asia/Dhaka' }) },
    foodMenu: {
      findMany: vi.fn().mockResolvedValue([row]),
      findFirst: vi.fn().mockResolvedValue({ ...row, announcedBy: ANNOUNCER.userId }),
      findUniqueOrThrow: vi.fn().mockResolvedValue(row),
      create: vi.fn().mockResolvedValue({ id: MENU_ID }),
      update: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
    },
    foodMenuItem: { createMany: vi.fn(), deleteMany: vi.fn() },
    auditLog: { create: vi.fn() },
    user: { findMany: vi.fn().mockResolvedValue([{ id: ANNOUNCER.userId }, { id: 'u-2' }]) },
    notification: { createMany: vi.fn() },
    $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run(db)),
  };
  return { db, service: new FoodMenusService(db as unknown as PrismaService) };
}

describe('FoodMenusService', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // 02:30 on 31 December in Dhaka, still 30 December in UTC.
    vi.setSystemTime(new Date('2026-12-30T20:30:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("lists only menus from the office's current day on, whatever the server's own day is", async () => {
    const { db, service } = makeService();

    await expect(service.listCurrent(caller('employee'))).resolves.toEqual({
      today: '2026-12-31',
      menus: [
        {
          id: MENU_ID,
          servingDate: '2026-12-31',
          announcer: { id: ANNOUNCER.userId, displayName: 'Nadia Rahman' },
          items: LUNCH.items,
          updatedAt: '2026-12-31T04:00:00.000Z',
        },
      ],
    });
    expect(db.foodMenu.findMany.mock.calls[0][0].where).toEqual({
      organizationId: ORG_ID,
      servingDate: { gte: new Date('2026-12-31') },
    });
  });

  it('lets only the Food Announcer announce or edit a menu', async () => {
    const { db, service } = makeService();

    for (const other of [caller('employee'), caller('super_admin'), caller('hr_manager')]) {
      await expect(service.create(LUNCH, other)).rejects.toThrow(ForbiddenException);
      await expect(service.update(MENU_ID, LUNCH, other)).rejects.toThrow(ForbiddenException);
    }
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('stores the dishes in order, deletes past menus and notifies everyone else', async () => {
    const { db, service } = makeService();

    await expect(service.create(LUNCH, ANNOUNCER)).resolves.toMatchObject({ id: MENU_ID });

    expect(db.foodMenu.deleteMany).toHaveBeenCalledWith({
      where: { organizationId: ORG_ID, servingDate: { lt: new Date('2026-12-31') } },
    });
    expect(db.foodMenuItem.createMany.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ position: 0, dish: 'plain-rice', isMain: false, menuId: MENU_ID }),
      expect.objectContaining({ position: 1, dish: 'goru-vuna', isMain: true }),
      expect.objectContaining({ position: 2, dish: 'vorta-other', customName: 'শুঁটকি ভর্তা' }),
    ]);
    const notifications = db.notification.createMany.mock.calls[0][0].data;
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      userId: 'u-2',
      title: 'Food menu announced for 31/12/2026',
      body: 'সাদা ভাত, গরু ভুনা, শুঁটকি ভর্তা',
    });
  });

  it('rejects a past date, and a second menu for the same date', async () => {
    const { db, service } = makeService();

    await expect(
      service.create({ ...LUNCH, servingDate: '2026-12-30' }, ANNOUNCER),
    ).rejects.toThrow(BadRequestException);

    db.foodMenu.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );
    await expect(service.create(LUNCH, ANNOUNCER)).rejects.toThrow(ConflictException);
  });

  it('replaces the dishes on edit without notifying anyone again', async () => {
    const { db, service } = makeService();

    await service.update(MENU_ID, { items: LUNCH.items.slice(0, 1) }, ANNOUNCER);

    expect(db.foodMenuItem.deleteMany).toHaveBeenCalledWith({
      where: { organizationId: ORG_ID, menuId: MENU_ID },
    });
    expect(db.foodMenuItem.createMany.mock.calls[0][0].data).toHaveLength(1);
    expect(db.notification.createMany).not.toHaveBeenCalled();
  });

  it('lets the announcer or a board manager remove a menu, and hides other organizations', async () => {
    const { db, service } = makeService();

    await expect(service.remove(MENU_ID, caller('employee'))).rejects.toThrow(ForbiddenException);
    await expect(service.remove(MENU_ID, ANNOUNCER)).resolves.toEqual({ id: MENU_ID });
    await expect(service.remove(MENU_ID, caller('super_admin'))).resolves.toEqual({ id: MENU_ID });

    db.foodMenu.findFirst.mockResolvedValue(null);
    await expect(service.remove(MENU_ID, ANNOUNCER)).rejects.toThrow(NotFoundException);
    expect(db.foodMenu.findFirst.mock.calls.at(-1)?.[0].where).toEqual({
      id: MENU_ID,
      organizationId: ORG_ID,
    });
  });
});
