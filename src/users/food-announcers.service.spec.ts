import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import type { PrismaService } from '../database/prisma.service.js';
import { FoodAnnouncersService } from './food-announcers.service.js';

const ORG_ID = '11111111-1111-1111-1111-111111111111';
const ADMIN_ID = '22222222-2222-2222-2222-222222222222';
const EMPLOYEE_ID = '33333333-3333-3333-3333-333333333333';

function caller(role: string, permissions?: Record<string, string>): AuthenticatedUser {
  return {
    userId: ADMIN_ID,
    organizationId: ORG_ID,
    sessionId: 'sess-1',
    roles: [role],
    permissions,
  };
}

function buildTx() {
  return {
    user: {
      findFirst: vi.fn().mockResolvedValue({
        id: EMPLOYEE_ID,
        username: 'nadia',
        userRoles: [{ role: { name: 'employee' } }],
      }),
    },
    role: { upsert: vi.fn().mockResolvedValue({ id: 'role-food', isSystem: true }) },
    userRole: {
      createMany: vi.fn().mockResolvedValue({ count: 1 }),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    auditLog: { create: vi.fn() },
  };
}

describe('FoodAnnouncersService', () => {
  let tx: ReturnType<typeof buildTx>;
  let service: FoodAnnouncersService;

  beforeEach(() => {
    tx = buildTx();
    service = new FoodAnnouncersService({
      $transaction: (fn: (client: typeof tx) => Promise<unknown>) => fn(tx),
    } as unknown as PrismaService);
  });

  it.each(['hr_manager', 'dept_head', 'employee', 'food_announcer'])(
    'forbids %s from managing the role',
    async (role) => {
      await expect(service.assign(EMPLOYEE_ID, caller(role))).rejects.toThrow(ForbiddenException);
      await expect(service.deactivate(EMPLOYEE_ID, caller(role))).rejects.toThrow(
        ForbiddenException,
      );
    },
  );

  it.each([caller('super_admin'), caller('admin', { 'user.manage': 'org' })])(
    'lets an administrator add the role next to the existing roles',
    async (admin) => {
      const result = await service.assign(EMPLOYEE_ID, admin);

      expect(result.roles).toEqual(['employee', 'food_announcer']);
      expect(result).not.toHaveProperty('userRoles');
      expect(tx.user.findFirst.mock.calls[0][0].where.organizationId).toBe(ORG_ID);
      expect(tx.userRole.deleteMany).not.toHaveBeenCalled();
      expect(tx.auditLog.create).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects users who are not active employees', async () => {
    tx.user.findFirst.mockResolvedValue(null);
    await expect(service.assign(EMPLOYEE_ID, caller('super_admin'))).rejects.toThrow(
      NotFoundException,
    );
    expect(tx.userRole.createMany).not.toHaveBeenCalled();
  });

  it('refuses to reuse a custom role with the same name', async () => {
    tx.role.upsert.mockResolvedValue({ id: 'custom', isSystem: false });
    await expect(service.assign(EMPLOYEE_ID, caller('super_admin'))).rejects.toThrow(
      ConflictException,
    );
    expect(tx.userRole.createMany).not.toHaveBeenCalled();
  });

  it('deactivates only the Food Announcer role', async () => {
    await expect(service.deactivate(EMPLOYEE_ID, caller('super_admin'))).resolves.toEqual({
      id: EMPLOYEE_ID,
    });
    expect(tx.userRole.deleteMany).toHaveBeenCalledWith({
      where: {
        organizationId: ORG_ID,
        userId: EMPLOYEE_ID,
        role: { name: 'food_announcer', isSystem: true },
      },
    });
  });

  it('returns 404 when the user does not hold the role', async () => {
    tx.userRole.deleteMany.mockResolvedValue({ count: 0 });
    await expect(service.deactivate(EMPLOYEE_ID, caller('super_admin'))).rejects.toThrow(
      NotFoundException,
    );
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });
});
