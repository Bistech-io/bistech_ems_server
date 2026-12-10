import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import { hasPermission } from '../auth/permission.utils.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type {
  DayOverrideStatus,
  UpdateOrganizationSettingsDto,
} from './dto/update-settings.dto.js';

export interface OrganizationSettingsData {
  workStart: string;
  graceMinutes: number;
  workEnd: string;
  weekendDays: number[];
  dayOverrides: Record<string, DayOverrideStatus>;
  timezone: string;
  name: string;
  slug: string;
  allowedOfficeIps: string[];
  ipRestrictionEnabled: boolean;
  currentIp: string | null;
}

const DEFAULT_SCHEDULE_SETTINGS = {
  workStart: '10:00',
  graceMinutes: 15,
  workEnd: '18:30',
  weekendDays: [5, 6],
};

const ORG_SECURITY_ADMIN_ROLES = new Set([
  'super_admin',
  'admin',
  'hr_manager',
  'hr',
]);

function canManageOrganizationSettings(caller: AuthenticatedUser): boolean {
  if (hasPermission(caller, 'org.settings.manage', 'org')) {
    return true;
  }
  return caller.roles.some((role) =>
    ORG_SECURITY_ADMIN_ROLES.has(role.trim().toLowerCase()),
  );
}

function isMissingAllowedOfficeIpsColumnError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const record = err as { code?: unknown; message?: unknown };
  if (record.code === 'P2022') return true;
  return (
    typeof record.message === 'string' &&
    record.message.includes('allowed_office_ips')
  );
}

function extractIpsFromSettingsJson(settings: unknown): string[] {
  if (!settings || typeof settings !== 'object') return [];
  const raw = (settings as Record<string, unknown>).allowedOfficeIps;
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function normalizeDayOverrides(raw: unknown): Record<string, DayOverrideStatus> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, DayOverrideStatus> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(key) && (value === 'working' || value === 'weekend')) {
      result[key] = value;
    }
  }
  return result;
}

function mergeDayOverrides(
  current: Record<string, DayOverrideStatus>,
  incoming: Record<string, DayOverrideStatus | null> | undefined,
  effectiveWeekendDays: number[],
): Record<string, DayOverrideStatus> {
  if (!incoming) return current;
  const weekendSet = new Set(effectiveWeekendDays);
  const next: Record<string, DayOverrideStatus> = { ...current };

  for (const [dateKey, value] of Object.entries(incoming)) {
    if (value === null) {
      delete next[dateKey];
      continue;
    }
    const dow = new Date(`${dateKey}T00:00:00Z`).getUTCDay();
    const defaultStatus: DayOverrideStatus = weekendSet.has(dow) ? 'weekend' : 'working';
    if (value === defaultStatus) {
      delete next[dateKey];
    } else {
      next[dateKey] = value;
    }
  }

  return next;
}

function resolveEffectiveOfficeIps(
  columnIps: unknown,
  settings: unknown,
): string[] {
  const fromColumn = Array.isArray(columnIps)
    ? columnIps.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
  if (fromColumn.length > 0) {
    return fromColumn;
  }
  return extractIpsFromSettingsJson(settings);
}

@Injectable()
export class OrganizationService {
  constructor(private readonly prisma: PrismaService) {}

  private async ensureAllowedOfficeIpsColumn(): Promise<boolean> {
    try {
      await this.prisma.$executeRawUnsafe(
        `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "allowed_office_ips" TEXT[] NOT NULL DEFAULT '{}'::text[]`,
      );
      return true;
    } catch {
      return false;
    }
  }

  private async findOrgWithIpFallback(organizationId: string) {
    try {
      return await this.prisma.organization.findUnique({
        where: { id: organizationId },
      });
    } catch (err) {
      if (!isMissingAllowedOfficeIpsColumnError(err)) throw err;
      const org = await this.prisma.organization.findUnique({
        where: { id: organizationId },
        select: {
          id: true,
          name: true,
          slug: true,
          timezone: true,
          settings: true,
        },
      });
      return org
        ? { ...org, allowedOfficeIps: extractIpsFromSettingsJson(org.settings) }
        : null;
    }
  }

  async getSettings(
    organizationId: string,
    caller?: AuthenticatedUser,
    clientIp: string | null = null,
  ): Promise<OrganizationSettingsData> {
    const org = await this.findOrgWithIpFallback(organizationId);

    if (!org) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Organization not found',
      });
    }

    const rawSettings = (org.settings as Record<string, unknown>) || {};
    const storedIps = resolveEffectiveOfficeIps(org.allowedOfficeIps, org.settings);
    const canViewIps = !caller || canManageOrganizationSettings(caller);

    return {
      workStart:
        typeof rawSettings.workStart === 'string'
          ? rawSettings.workStart
          : DEFAULT_SCHEDULE_SETTINGS.workStart,
      graceMinutes:
        typeof rawSettings.graceMinutes === 'number'
          ? rawSettings.graceMinutes
          : DEFAULT_SCHEDULE_SETTINGS.graceMinutes,
      workEnd:
        typeof rawSettings.workEnd === 'string'
          ? rawSettings.workEnd
          : DEFAULT_SCHEDULE_SETTINGS.workEnd,
      weekendDays: Array.isArray(rawSettings.weekendDays)
        ? (rawSettings.weekendDays as number[])
        : DEFAULT_SCHEDULE_SETTINGS.weekendDays,
      dayOverrides: normalizeDayOverrides(rawSettings.dayOverrides),
      timezone: org.timezone,
      name: org.name,
      slug: org.slug,
      allowedOfficeIps: canViewIps ? storedIps : [],
      ipRestrictionEnabled: storedIps.length > 0,
      currentIp: canViewIps ? clientIp : null,
    };
  }

  async updateSettings(
    organizationId: string,
    dto: UpdateOrganizationSettingsDto,
    caller: AuthenticatedUser,
    clientIp: string | null = null,
  ): Promise<OrganizationSettingsData> {
    if (!canManageOrganizationSettings(caller)) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'You do not have permission to update organization settings',
      });
    }

    const org = await this.findOrgWithIpFallback(organizationId);

    if (!org) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Organization not found',
      });
    }

    const currentSettings = (org.settings as Record<string, unknown>) || {};
    const currentAllowedIps = resolveEffectiveOfficeIps(org.allowedOfficeIps, org.settings);
    const effectiveWeekendDays =
      dto.weekendDays !== undefined
        ? dto.weekendDays
        : Array.isArray(currentSettings.weekendDays)
          ? (currentSettings.weekendDays as number[])
          : DEFAULT_SCHEDULE_SETTINGS.weekendDays;
    const currentDayOverrides = normalizeDayOverrides(currentSettings.dayOverrides);
    const mergedDayOverrides = mergeDayOverrides(
      currentDayOverrides,
      dto.dayOverrides,
      effectiveWeekendDays,
    );
    const updatedSettings = {
      ...currentSettings,
      ...(dto.workStart !== undefined ? { workStart: dto.workStart } : {}),
      ...(dto.graceMinutes !== undefined ? { graceMinutes: dto.graceMinutes } : {}),
      ...(dto.workEnd !== undefined ? { workEnd: dto.workEnd } : {}),
      ...(dto.weekendDays !== undefined ? { weekendDays: dto.weekendDays } : {}),
      ...(dto.dayOverrides !== undefined ? { dayOverrides: mergedDayOverrides } : {}),
      ...(dto.allowedOfficeIps !== undefined
        ? { allowedOfficeIps: dto.allowedOfficeIps }
        : {}),
    };

    const finalWorkStart =
      (updatedSettings.workStart as string) || DEFAULT_SCHEDULE_SETTINGS.workStart;
    const finalWorkEnd =
      (updatedSettings.workEnd as string) || DEFAULT_SCHEDULE_SETTINGS.workEnd;

    if (finalWorkStart >= finalWorkEnd) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'workStart must be earlier than workEnd',
        details: [
          {
            field: 'workEnd',
            message: 'workEnd must be later than workStart',
          },
        ],
      });
    }

    const baseUpdateData: Prisma.OrganizationUpdateInput = {
      settings: updatedSettings as Prisma.InputJsonValue,
      ...(dto.timezone !== undefined ? { timezone: dto.timezone } : {}),
    };

    const updateData: Prisma.OrganizationUpdateInput = {
      ...baseUpdateData,
      ...(dto.allowedOfficeIps !== undefined
        ? { allowedOfficeIps: dto.allowedOfficeIps }
        : {}),
    };

    const baseOrgSelect = {
      id: true,
      name: true,
      slug: true,
      timezone: true,
      settings: true,
    } as const;

    const fullOrgSelect = {
      ...baseOrgSelect,
      allowedOfficeIps: true,
    } as const;

    const isUpdatingOfficeIps = dto.allowedOfficeIps !== undefined;

    let updatedOrg: {
      timezone: string;
      name: string;
      slug: string;
      allowedOfficeIps?: string[];
      settings?: unknown;
    };

    try {
      updatedOrg = await this.prisma.organization.update({
        where: { id: organizationId },
        data: updateData,
        select: isUpdatingOfficeIps ? fullOrgSelect : baseOrgSelect,
      });
    } catch (err) {
      if (!isMissingAllowedOfficeIpsColumnError(err)) throw err;
      const columnAdded = await this.ensureAllowedOfficeIpsColumn();
      if (columnAdded && isUpdatingOfficeIps) {
        updatedOrg = await this.prisma.organization.update({
          where: { id: organizationId },
          data: updateData,
          select: fullOrgSelect,
        });
      } else {
        // Persist in organizations.settings JSONB when DB lacks column / DDL privileges
        updatedOrg = await this.prisma.organization.update({
          where: { id: organizationId },
          data: baseUpdateData,
          select: baseOrgSelect,
        });
      }
    }

    const finalAllowedIps =
      dto.allowedOfficeIps !== undefined
        ? dto.allowedOfficeIps
        : resolveEffectiveOfficeIps(updatedOrg.allowedOfficeIps, updatedOrg.settings ?? updatedSettings);

    const scheduleChanged =
      dto.workStart !== undefined ||
      dto.workEnd !== undefined ||
      dto.graceMinutes !== undefined ||
      dto.timezone !== undefined ||
      dto.weekendDays !== undefined ||
      dto.dayOverrides !== undefined;
    const ipChanged = dto.allowedOfficeIps !== undefined;

    if (
      (scheduleChanged || ipChanged) &&
      this.prisma.user &&
      typeof this.prisma.user.findMany === 'function'
    ) {
      const activeUsers = await this.prisma.user.findMany({
        where: { organizationId, accountStatus: 'active' },
        select: { id: true },
      });
      const changedSummary: string[] = [];
      if (scheduleChanged) changedSummary.push(`Shift ${finalWorkStart}–${finalWorkEnd}`);
      if (ipChanged) changedSummary.push('Office network IP policy');
      const ts = Date.now();

      await NotificationsService.emitNotifications(this.prisma, {
        organizationId,
        excludeUserId: caller.userId,
        events: activeUsers.map((u) => ({
          userId: u.id,
          type: 'organization.settings_updated',
          title: 'Organization attendance policy updated',
          body: changedSummary.join(' · '),
          payload: {
            scheduleChanged,
            ipChanged,
            href: '/attendance',
          },
          dedupeKey: `organization.settings_updated:${organizationId}:${u.id}:${ts}`,
        })),
      });
    }

    // Write audit log entry
    await this.prisma.auditLog.create({
      data: {
        organizationId,
        actorUserId: caller.userId,
        action: 'organization.settings.updated',
        entityType: 'organization',
        entityId: organizationId,
        ipAddress: clientIp ?? undefined,
        metadata: {
          previous: {
            ...currentSettings,
            timezone: org.timezone,
            ...(dto.allowedOfficeIps !== undefined
              ? { allowedOfficeIps: currentAllowedIps }
              : {}),
          },
          updated: {
            ...updatedSettings,
            timezone: updatedOrg.timezone,
            ...(dto.allowedOfficeIps !== undefined
              ? { allowedOfficeIps: finalAllowedIps }
              : {}),
          },
        } as Prisma.InputJsonValue,
      },
    });

    return {
      workStart:
        typeof updatedSettings.workStart === 'string'
          ? updatedSettings.workStart
          : DEFAULT_SCHEDULE_SETTINGS.workStart,
      graceMinutes:
        typeof updatedSettings.graceMinutes === 'number'
          ? updatedSettings.graceMinutes
          : DEFAULT_SCHEDULE_SETTINGS.graceMinutes,
      workEnd:
        typeof updatedSettings.workEnd === 'string'
          ? updatedSettings.workEnd
          : DEFAULT_SCHEDULE_SETTINGS.workEnd,
      weekendDays: effectiveWeekendDays,
      dayOverrides: mergedDayOverrides,
      timezone: updatedOrg.timezone,
      name: updatedOrg.name,
      slug: updatedOrg.slug,
      allowedOfficeIps: finalAllowedIps,
      ipRestrictionEnabled: finalAllowedIps.length > 0,
      currentIp: clientIp,
    };
  }
}
