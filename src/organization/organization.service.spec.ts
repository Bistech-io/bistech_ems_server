import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  OrganizationService,
  type OrganizationSettingsData,
} from './organization.service.js';
import {
  ForbiddenException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import type { PrismaService } from '../database/prisma.service.js';
import type { AuthenticatedUser } from '../auth/auth.guard.js';

describe('OrganizationService', () => {
  let service: OrganizationService;
  let mockPrisma: any;

  const mockOrg = {
    id: 'org-uuid-1',
    name: 'BisTech',
    slug: 'bistech',
    timezone: 'Asia/Dhaka',
    allowedOfficeIps: [] as string[],
    settings: {
      workStart: '10:00',
      graceMinutes: 15,
      workEnd: '18:30',
      weekendDays: [5, 6],
    },
  };

  const adminCaller: AuthenticatedUser = {
    userId: 'user-admin-uuid',
    organizationId: 'org-uuid-1',
    sessionId: 'session-1',
    roles: ['super_admin'],
  };

  const hrCaller: AuthenticatedUser = {
    userId: 'user-hr-uuid',
    organizationId: 'org-uuid-1',
    sessionId: 'session-2',
    roles: ['hr_manager'],
  };

  const employeeCaller: AuthenticatedUser = {
    userId: 'user-emp-uuid',
    organizationId: 'org-uuid-1',
    sessionId: 'session-3',
    roles: ['employee'],
  };

  beforeEach(() => {
    mockPrisma = {
      organization: {
        findUnique: vi.fn(),
        update: vi.fn(),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
      },
    };

    service = new OrganizationService(mockPrisma as unknown as PrismaService);
  });

  describe('getSettings', () => {
    it('returns settings correctly for valid organization', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue(mockOrg);

      const result = await service.getSettings('org-uuid-1');

      expect(mockPrisma.organization.findUnique).toHaveBeenCalledWith({
        where: { id: 'org-uuid-1' },
      });
      expect(result).toEqual({
        workStart: '10:00',
        graceMinutes: 15,
        workEnd: '18:30',
        weekendDays: [5, 6],
        dayOverrides: {},
        timezone: 'Asia/Dhaka',
        name: 'BisTech',
        slug: 'bistech',
        allowedOfficeIps: [],
        ipRestrictionEnabled: false,
        currentIp: null,
      });
    });

    it('redacts allowedOfficeIps and currentIp for regular employees while exposing them to admin/hr/super_admin', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue({
        ...mockOrg,
        allowedOfficeIps: ['203.0.113.10'],
      });

      const empResult = await service.getSettings('org-uuid-1', employeeCaller, '203.0.113.10');
      expect(empResult.ipRestrictionEnabled).toBe(true);
      expect(empResult.allowedOfficeIps).toEqual([]);
      expect(empResult.currentIp).toBeNull();

      const hrResult = await service.getSettings('org-uuid-1', hrCaller, '203.0.113.10');
      expect(hrResult.ipRestrictionEnabled).toBe(true);
      expect(hrResult.allowedOfficeIps).toEqual(['203.0.113.10']);
      expect(hrResult.currentIp).toBe('203.0.113.10');
    });

    it('throws NotFoundException if organization does not exist', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue(null);

      await expect(service.getSettings('non-existent-org')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('updateSettings', () => {
    it('allows super_admin to update settings and logs audit', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue(mockOrg);
      mockPrisma.organization.update.mockResolvedValue({
        ...mockOrg,
        settings: {
          workStart: '09:00',
          graceMinutes: 20,
          workEnd: '18:00',
          weekendDays: [5, 6],
        },
      });

      const result = await service.updateSettings(
        'org-uuid-1',
        {
          workStart: '09:00',
          graceMinutes: 20,
          workEnd: '18:00',
        },
        adminCaller,
      );

      expect(result.workStart).toBe('09:00');
      expect(result.graceMinutes).toBe(20);
      expect(result.workEnd).toBe('18:00');
      expect(result.weekendDays).toEqual([5, 6]);

      expect(mockPrisma.organization.update).toHaveBeenCalledWith({
        where: { id: 'org-uuid-1' },
        data: {
          settings: {
            workStart: '09:00',
            graceMinutes: 20,
            workEnd: '18:00',
            weekendDays: [5, 6],
          },
        },
        select: {
          id: true,
          name: true,
          slug: true,
          timezone: true,
          settings: true,
        },
      });

      expect(mockPrisma.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          organizationId: 'org-uuid-1',
          actorUserId: 'user-admin-uuid',
          action: 'organization.settings.updated',
          entityType: 'organization',
          entityId: 'org-uuid-1',
        }),
      });
    });

    it('allows hr_manager to update settings', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue(mockOrg);
      mockPrisma.organization.update.mockResolvedValue({
        ...mockOrg,
        settings: {
          workStart: '10:00',
          graceMinutes: 10,
          workEnd: '18:30',
          weekendDays: [6, 7],
        },
      });

      const result = await service.updateSettings(
        'org-uuid-1',
        {
          graceMinutes: 10,
          weekendDays: [6, 7],
        },
        hrCaller,
      );

      expect(result.graceMinutes).toBe(10);
      expect(result.weekendDays).toEqual([6, 7]);
      expect(mockPrisma.organization.update).toHaveBeenCalled();
    });

    it('rejects update from regular employee with ForbiddenException', async () => {
      await expect(
        service.updateSettings('org-uuid-1', { graceMinutes: 30 }, employeeCaller),
      ).rejects.toThrow(ForbiddenException);

      expect(mockPrisma.organization.update).not.toHaveBeenCalled();
    });

    it('allows admin role to update allowedOfficeIps and audits the change', async () => {
      const adminRoleCaller: AuthenticatedUser = {
        userId: 'user-org-admin-uuid',
        organizationId: 'org-uuid-1',
        sessionId: 'session-4',
        roles: ['admin'],
      };
      mockPrisma.organization.findUnique.mockResolvedValue(mockOrg);
      mockPrisma.organization.update.mockResolvedValue({
        ...mockOrg,
        allowedOfficeIps: ['203.0.113.42', '103.45.20.0/24'],
      });

      const result = await service.updateSettings(
        'org-uuid-1',
        { allowedOfficeIps: ['203.0.113.42', '103.45.20.0/24'] },
        adminRoleCaller,
        '203.0.113.42',
      );

      expect(result.allowedOfficeIps).toEqual(['203.0.113.42', '103.45.20.0/24']);
      expect(result.ipRestrictionEnabled).toBe(true);
      expect(mockPrisma.organization.update).toHaveBeenCalledWith({
        where: { id: 'org-uuid-1' },
        data: expect.objectContaining({
          allowedOfficeIps: ['203.0.113.42', '103.45.20.0/24'],
          settings: expect.objectContaining({
            allowedOfficeIps: ['203.0.113.42', '103.45.20.0/24'],
          }),
        }),
        select: {
          id: true,
          name: true,
          slug: true,
          timezone: true,
          settings: true,
          allowedOfficeIps: true,
        },
      });
      expect(mockPrisma.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'organization.settings.updated',
          ipAddress: '203.0.113.42',
          metadata: expect.objectContaining({
            previous: expect.objectContaining({ allowedOfficeIps: [] }),
            updated: expect.objectContaining({
              allowedOfficeIps: ['203.0.113.42', '103.45.20.0/24'],
            }),
          }),
        }),
      });
    });

    it('falls back to persisting and reading allowedOfficeIps inside organizations.settings JSONB when allowed_office_ips column is missing and DDL is denied', async () => {
      const p2022Error = Object.assign(new Error('column organizations.allowed_office_ips does not exist'), {
        code: 'P2022',
      });

      mockPrisma.$executeRawUnsafe = vi.fn().mockRejectedValue(new Error('permission denied for table organizations'));

      // 1st findUnique fails with P2022, fallback select succeeds with settings JSONB
      mockPrisma.organization.findUnique
        .mockRejectedValueOnce(p2022Error)
        .mockResolvedValueOnce({
          id: 'org-uuid-1',
          name: 'BisTech',
          slug: 'bistech',
          timezone: 'Asia/Dhaka',
          settings: mockOrg.settings,
        });

      // 1st update fails with P2022, fallback JSONB update succeeds
      mockPrisma.organization.update
        .mockRejectedValueOnce(p2022Error)
        .mockResolvedValueOnce({
          id: 'org-uuid-1',
          name: 'BisTech',
          slug: 'bistech',
          timezone: 'Asia/Dhaka',
          settings: {
            ...mockOrg.settings,
            allowedOfficeIps: ['202.83.124.78'],
          },
        });

      const saved = await service.updateSettings(
        'org-uuid-1',
        { allowedOfficeIps: ['202.83.124.78'] },
        adminCaller,
        '202.83.124.78',
      );
      expect(saved.allowedOfficeIps).toEqual(['202.83.124.78']);
      expect(saved.ipRestrictionEnabled).toBe(true);

      // Subsequent GET (after reload) still reads persisted IPs from settings JSONB
      mockPrisma.organization.findUnique
        .mockRejectedValueOnce(p2022Error)
        .mockResolvedValueOnce({
          id: 'org-uuid-1',
          name: 'BisTech',
          slug: 'bistech',
          timezone: 'Asia/Dhaka',
          settings: {
            ...mockOrg.settings,
            allowedOfficeIps: ['202.83.124.78'],
          },
        });

      const reloaded = await service.getSettings('org-uuid-1', adminCaller, '202.83.124.78');
      expect(reloaded.allowedOfficeIps).toEqual(['202.83.124.78']);
      expect(reloaded.ipRestrictionEnabled).toBe(true);
    });

    it('allows super_admin to update settings and timezone and logs audit with previous and updated timezone', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue(mockOrg);
      mockPrisma.organization.update.mockResolvedValue({
        ...mockOrg,
        timezone: 'Asia/Dubai',
        settings: {
          workStart: '09:00',
          graceMinutes: 20,
          workEnd: '18:00',
          weekendDays: [5, 6],
        },
      });

      const result = await service.updateSettings(
        'org-uuid-1',
        {
          workStart: '09:00',
          graceMinutes: 20,
          workEnd: '18:00',
          timezone: 'Asia/Dubai',
        },
        adminCaller,
      );

      expect(result.workStart).toBe('09:00');
      expect(result.graceMinutes).toBe(20);
      expect(result.workEnd).toBe('18:00');
      expect(result.timezone).toBe('Asia/Dubai');
      expect(result.weekendDays).toEqual([5, 6]);

      expect(mockPrisma.organization.update).toHaveBeenCalledWith({
        where: { id: 'org-uuid-1' },
        data: {
          settings: {
            workStart: '09:00',
            graceMinutes: 20,
            workEnd: '18:00',
            weekendDays: [5, 6],
          },
          timezone: 'Asia/Dubai',
        },
        select: {
          id: true,
          name: true,
          slug: true,
          timezone: true,
          settings: true,
        },
      });

      expect(mockPrisma.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          organizationId: 'org-uuid-1',
          actorUserId: 'user-admin-uuid',
          action: 'organization.settings.updated',
          entityType: 'organization',
          entityId: 'org-uuid-1',
          metadata: {
            previous: {
              workStart: '10:00',
              graceMinutes: 15,
              workEnd: '18:30',
              weekendDays: [5, 6],
              timezone: 'Asia/Dhaka',
            },
            updated: {
              workStart: '09:00',
              graceMinutes: 20,
              workEnd: '18:00',
              weekendDays: [5, 6],
              timezone: 'Asia/Dubai',
            },
          },
        }),
      });
    });

    it('throws BadRequestException if workStart is not earlier than workEnd', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue(mockOrg);

      await expect(
        service.updateSettings(
          'org-uuid-1',
          {
            workStart: '19:00',
            workEnd: '18:00',
          },
          adminCaller,
        ),
      ).rejects.toThrow(BadRequestException);

      expect(mockPrisma.organization.update).not.toHaveBeenCalled();
    });

    it('supports toggling weekend to working day and working day to weekend via dayOverrides', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue(mockOrg);
      mockPrisma.organization.update.mockResolvedValue({
        ...mockOrg,
        settings: {
          ...mockOrg.settings,
          dayOverrides: {
            '2026-12-11': 'working', // Friday (default weekend) -> working
            '2026-12-16': 'weekend', // Wednesday (default working) -> weekend
          },
        },
      });

      const result = await service.updateSettings(
        'org-uuid-1',
        {
          dayOverrides: {
            '2026-12-11': 'working',
            '2026-12-16': 'weekend',
            '2026-12-12': 'weekend', // Saturday already weekend by default -> pruned
          },
        },
        adminCaller,
      );

      expect(result.dayOverrides).toEqual({
        '2026-12-11': 'working',
        '2026-12-16': 'weekend',
      });

      expect(mockPrisma.organization.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            settings: expect.objectContaining({
              dayOverrides: {
                '2026-12-11': 'working',
                '2026-12-16': 'weekend',
              },
            }),
          }),
        }),
      );
    });
  });
});

