import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import { AuthService } from '../auth/auth.service.js';
import type { MailService } from '../common/mail/mail.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import { DepartmentsService } from '../departments/departments.service.js';
import { EmployeesService } from '../employees/employees.service.js';
import { UsersService } from '../users/users.service.js';

const ORG_ID = '00000000-0000-4000-8000-000000000001';
const ADMIN_ID = '00000000-0000-4000-8000-000000000010';
const TARGET_USER_ID = '00000000-0000-4000-8000-000000000020';
const TARGET_EMP_ID = '00000000-0000-4000-8000-000000000030';
const DEPT_ID = '00000000-0000-4000-8000-000000000040';
const DESIG_ID = '00000000-0000-4000-8000-000000000050';

const ADMIN_CALLER: AuthenticatedUser = {
  userId: ADMIN_ID,
  organizationId: ORG_ID,
  sessionId: 'sess-admin',
  roles: ['super_admin'],
  permissions: {
    'employee.create': 'org',
    'role.manage': 'org',
    'department.head.assign': 'org',
  },
};

describe('Phase 3 (P2) Governance, Onboarding & Security Notifications', () => {
  it('emits employee.welcome notification and sends onboarding email on createEmployee', async () => {
    const notifCreateMany = vi.fn().mockResolvedValue({ count: 1 });
    const sendWelcomeOnboardingEmail = vi.fn().mockResolvedValue(undefined);

    const prisma = {
      department: {
        findUnique: vi.fn().mockResolvedValue({
          id: DEPT_ID,
          name: 'Engineering',
          archivedAt: null,
          headEmployeeId: null,
        }),
      },
      designation: {
        findUnique: vi.fn().mockResolvedValue({
          id: DESIG_ID,
          title: 'Backend Engineer',
          archivedAt: null,
        }),
      },
      user: { findUnique: vi.fn().mockResolvedValue(null) },
      employee: { findFirst: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          organization: {
            findUniqueOrThrow: vi.fn().mockResolvedValue({
              id: ORG_ID,
              employeeCodePrefix: 'BST',
              lastEmployeeNumber: 1,
            }),
            update: vi.fn().mockResolvedValue({ id: ORG_ID }),
          },
          user: {
            findMany: vi.fn().mockResolvedValue([]),
            create: vi.fn().mockResolvedValue({
              id: TARGET_USER_ID,
              username: 'tariq.hasan',
              displayName: 'Tariq Hasan',
              email: 'tariq@bistech.io',
              accountStatus: 'active',
            }),
          },
          role: {
            findUnique: vi.fn().mockResolvedValue({ id: 'role-emp', name: 'employee' }),
          },
          userRole: { create: vi.fn().mockResolvedValue({}) },
          employee: {
            create: vi.fn().mockResolvedValue({
              id: TARGET_EMP_ID,
              firstName: 'Tariq',
              lastName: 'Hasan',
              workEmail: 'tariq@bistech.io',
              phone: null,
              employmentType: 'full_time',
              employmentStatus: 'active',
              joiningDate: new Date('2026-12-10T00:00:00Z'),
              createdAt: new Date('2026-12-10T00:00:00Z'),
            }),
          },
          employeeProfile: { create: vi.fn().mockResolvedValue({}) },
          employeeEmploymentHistory: { create: vi.fn().mockResolvedValue({}) },
          auditLog: { create: vi.fn().mockResolvedValue({}) },
          notification: { createMany: notifCreateMany },
        }),
      ),
    } as unknown as PrismaService;

    const mailService = {
      sendWelcomeOnboardingEmail,
    } as unknown as MailService;

    const service = new EmployeesService(prisma, mailService);
    const created = await service.createEmployee(
      {
        firstName: 'Tariq',
        lastName: 'Hasan',
        username: 'tariq.hasan',
        workEmail: 'tariq@bistech.io',
        departmentId: DEPT_ID,
        designationId: DESIG_ID,
        employmentType: 'full_time',
        joiningDate: '2026-12-10',
        password: 'TempPassword#2026',
      } as never,
      ADMIN_CALLER,
    );

    expect(created.employeeCode).toBe('BST-1001');
    expect(notifCreateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            userId: TARGET_USER_ID,
            type: 'employee.welcome',
          }),
        ],
      }),
    );
    expect(sendWelcomeOnboardingEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'tariq@bistech.io',
        username: 'tariq.hasan',
        employeeCode: 'BST-1001',
      }),
    );
  });

  it('emits rbac.user_roles_updated notification and email when roles change', async () => {
    const notifCreateMany = vi.fn().mockResolvedValue({ count: 1 });
    const sendGovernanceUpdateEmail = vi.fn().mockResolvedValue(undefined);

    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          user: {
            findUnique: vi.fn().mockResolvedValue({
              id: TARGET_USER_ID,
              email: 'nadia@bistech.io',
              displayName: 'Nadia Rahman',
              accountStatus: 'active',
              userRoles: [{ role: { id: 'r-emp', name: 'employee' } }],
            }),
          },
          role: {
            findMany: vi.fn().mockResolvedValue([{ id: 'r-hr', name: 'hr_manager' }]),
          },
          userRole: {
            deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
            createMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
          employee: { findFirst: vi.fn().mockResolvedValue(null) },
          auditLog: { create: vi.fn().mockResolvedValue({}) },
          notification: { createMany: notifCreateMany },
        }),
      ),
    } as unknown as PrismaService;

    const service = new UsersService(prisma, {
      sendGovernanceUpdateEmail,
    } as unknown as MailService);

    await service.updateUserRoles(TARGET_USER_ID, { roles: ['hr_manager'] }, ADMIN_CALLER);

    expect(notifCreateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            userId: TARGET_USER_ID,
            type: 'rbac.user_roles_updated',
          }),
        ],
      }),
    );
    expect(sendGovernanceUpdateEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'nadia@bistech.io' }),
    );
  });

  it('emits department.head_assigned and department.head_removed on assignDepartmentHead', async () => {
    const notifCreateMany = vi.fn().mockResolvedValue({ count: 2 });
    const sendGovernanceUpdateEmail = vi.fn().mockResolvedValue(undefined);

    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          department: {
            findFirst: vi.fn().mockResolvedValue({
              id: DEPT_ID,
              name: 'Engineering',
              headEmployeeId: 'old-head-emp',
              headEmployee: { id: 'old-head-emp', userId: 'old-head-user' },
            }),
            update: vi.fn().mockResolvedValue({
              id: DEPT_ID,
              name: 'Engineering',
              description: null,
              headEmployeeId: TARGET_EMP_ID,
              headEmployee: {
                id: TARGET_EMP_ID,
                firstName: 'Farhan',
                lastName: 'Ahmed',
                employeeCode: 'BST-0005',
              },
            }),
            count: vi.fn().mockResolvedValue(0),
          },
          employee: {
            findFirst: vi.fn().mockResolvedValue({
              id: TARGET_EMP_ID,
              userId: TARGET_USER_ID,
              workEmail: 'farhan@bistech.io',
              firstName: 'Farhan',
              lastName: 'Ahmed',
              employmentStatus: 'active',
            }),
          },
          role: { findFirst: vi.fn().mockResolvedValue({ id: 'role-head' }) },
          userRole: {
            upsert: vi.fn().mockResolvedValue({}),
            deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
          auditLog: { create: vi.fn().mockResolvedValue({}) },
          notification: { createMany: notifCreateMany },
        }),
      ),
    } as unknown as PrismaService;

    const service = new DepartmentsService(prisma, {
      sendGovernanceUpdateEmail,
    } as unknown as MailService);

    await service.assignDepartmentHead(DEPT_ID, { employeeId: TARGET_EMP_ID }, ADMIN_CALLER);

    expect(notifCreateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.arrayContaining([
          expect.objectContaining({
            userId: TARGET_USER_ID,
            type: 'department.head_assigned',
          }),
          expect.objectContaining({
            userId: 'old-head-user',
            type: 'department.head_removed',
          }),
        ]),
      }),
    );
    expect(sendGovernanceUpdateEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'farhan@bistech.io' }),
    );
  });

  it('emits auth.session_compromised and security email on refresh token reuse detection', async () => {
    const notifCreateMany = vi.fn().mockResolvedValue({ count: 1 });
    const sendSecurityAlertEmail = vi.fn().mockResolvedValue(undefined);

    const prisma = {
      userSession: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'sess-1',
          organizationId: ORG_ID,
          familyId: 'fam-1',
          revokedAt: new Date('2026-12-01T00:00:00Z'),
          rotatedAt: null,
          user: {
            id: TARGET_USER_ID,
            email: 'nadia@bistech.io',
            displayName: 'Nadia Rahman',
          },
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 2 }),
      },
      notification: { createMany: notifCreateMany },
    } as unknown as PrismaService;

    const authService = new AuthService(prisma, {
      sendSecurityAlertEmail,
    } as unknown as MailService);

    await expect(authService.refresh('reused-token')).rejects.toThrow(
      'Session revoked due to token reuse detection',
    );
    expect(notifCreateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            userId: TARGET_USER_ID,
            type: 'auth.session_compromised',
          }),
        ],
      }),
    );
    expect(sendSecurityAlertEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'nadia@bistech.io' }),
    );
  });
});
