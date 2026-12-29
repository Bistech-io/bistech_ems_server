import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import * as argon2 from 'argon2';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import { GUEST_PERMISSIONS } from '../auth/permission.utils.js';
import type { PrismaService } from '../database/prisma.service.js';
import { GuestAccountsService } from './guest-accounts.service.js';

const ORG_ID = '11111111-1111-1111-1111-111111111111';
const ADMIN_ID = '22222222-2222-2222-2222-222222222222';
const GUEST_ID = '33333333-3333-3333-3333-333333333333';

function caller(role: string): AuthenticatedUser {
  return { userId: ADMIN_ID, organizationId: ORG_ID, sessionId: 'sess-1', roles: [role] };
}

const DTO = {
  displayName: 'Client Demo',
  username: 'client.demo',
  email: 'client@example.com',
  password: 'long-enough-1',
};

function buildTx() {
  return {
    role: { upsert: vi.fn().mockResolvedValue({ id: 'role-guest', isSystem: true }) },
    permission: {
      findMany: vi.fn().mockResolvedValue([{ id: 'perm-1', key: 'employee.read' }]),
    },
    rolePermission: { createMany: vi.fn() },
    user: {
      create: vi.fn().mockResolvedValue({ id: GUEST_ID, username: DTO.username }),
      findFirst: vi.fn().mockResolvedValue({ id: GUEST_ID, username: DTO.username }),
      update: vi.fn(),
    },
    userRole: { create: vi.fn(), deleteMany: vi.fn() },
    userSession: { deleteMany: vi.fn() },
    authToken: { deleteMany: vi.fn() },
    otpChallenge: { deleteMany: vi.fn() },
    auditLog: { create: vi.fn() },
  };
}

describe('GuestAccountsService', () => {
  let tx: ReturnType<typeof buildTx>;
  let service: GuestAccountsService;

  beforeEach(() => {
    tx = buildTx();
    service = new GuestAccountsService({
      $transaction: (fn: (client: typeof tx) => Promise<unknown>) => fn(tx),
    } as unknown as PrismaService);
  });

  it.each(['hr_manager', 'dept_head', 'employee', 'guest'])(
    'forbids %s from creating or deleting guests',
    async (role) => {
      await expect(service.createGuest(DTO, caller(role))).rejects.toThrow(ForbiddenException);
      await expect(service.deleteGuest(GUEST_ID, caller(role))).rejects.toThrow(
        ForbiddenException,
      );
    },
  );

  it('creates an active guest with only the guest role and a hashed password', async () => {
    const guest = await service.createGuest(DTO, caller('super_admin'));

    expect(guest).toMatchObject({ id: GUEST_ID, roles: ['guest'] });
    const { data } = tx.user.create.mock.calls[0][0];
    expect(data).toMatchObject({ organizationId: ORG_ID, accountStatus: 'active' });
    expect(await argon2.verify(data.passwordHash, DTO.password)).toBe(true);
    expect(tx.userRole.create).toHaveBeenCalledTimes(1);
    expect(tx.rolePermission.createMany).toHaveBeenCalledWith({
      data: [
        { roleId: 'role-guest', permissionId: 'perm-1', scope: GUEST_PERMISSIONS['employee.read'] },
      ],
      skipDuplicates: true,
    });
    expect(JSON.stringify(tx.auditLog.create.mock.calls)).not.toContain(DTO.password);
  });

  it('refuses to reuse a custom role that is already named guest', async () => {
    tx.role.upsert.mockResolvedValue({ id: 'custom', isSystem: false });
    await expect(service.createGuest(DTO, caller('super_admin'))).rejects.toThrow(
      ConflictException,
    );
    expect(tx.user.create).not.toHaveBeenCalled();
  });

  it('reports a taken username or email as a conflict', async () => {
    tx.user.create.mockRejectedValue({ code: 'P2002' });
    await expect(service.createGuest(DTO, caller('super_admin'))).rejects.toThrow(
      ConflictException,
    );
  });

  it('deletes a guest: access removed, sign-in details cleared, username and email freed', async () => {
    await expect(service.deleteGuest(GUEST_ID, caller('super_admin'))).resolves.toEqual({
      id: GUEST_ID,
    });

    const where = { organizationId: ORG_ID, userId: GUEST_ID };
    for (const table of [tx.userSession, tx.authToken, tx.otpChallenge, tx.userRole]) {
      expect(table.deleteMany).toHaveBeenCalledWith({ where });
    }
    expect(tx.user.update.mock.calls[0][0].data).toEqual({
      username: `deleted-guest-${GUEST_ID}`,
      email: `deleted-guest-${GUEST_ID}@deleted.invalid`,
      passwordHash: null,
      passwordResetTokenHash: null,
      passwordResetExpiresAt: null,
      accountStatus: 'disabled',
    });
  });

  it('returns 404 and changes nothing when the user is not a guest', async () => {
    tx.user.findFirst.mockResolvedValue(null);
    await expect(service.deleteGuest(ADMIN_ID, caller('super_admin'))).rejects.toThrow(
      NotFoundException,
    );
    expect(tx.user.findFirst.mock.calls[0][0].where).toMatchObject({
      organizationId: ORG_ID,
      userRoles: { some: { role: { name: 'guest', isSystem: true } } },
    });
    expect(tx.userRole.deleteMany).not.toHaveBeenCalled();
    expect(tx.user.update).not.toHaveBeenCalled();
  });
});
