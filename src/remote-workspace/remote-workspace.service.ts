import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type {
  AvatarPreference,
  Prisma,
  RemoteAvatarDeskItem,
  RemoteAvatarDressColor,
  RemoteAvatarDressStyle,
  RemoteAvatarGenderSet,
  RemoteAvatarHairColor,
  RemoteAvatarHairStyle,
  RemoteAvatarHeadCovering,
  RemoteDeskStatus,
} from '@prisma/client';
import { getOrgZonedParts, normalizeOrgSettings } from '../attendance/absence.query.js';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  DRESS_COLORS,
  MALE_DRESS_STYLES,
  MALE_HAIR_STYLES,
  MALE_HEAD_COVERINGS,
  type PutRemoteAvatarDto,
  type PutRemoteNoteDto,
  type PutRemoteTalkDto,
  type UpdateRemoteStatusDto,
} from './dto/remote-workspace.dto.js';

export interface AvatarPreferenceDto {
  genderSet: RemoteAvatarGenderSet;
  hairStyle: RemoteAvatarHairStyle;
  hairColor: RemoteAvatarHairColor;
  headCovering: RemoteAvatarHeadCovering;
  dressStyle: RemoteAvatarDressStyle;
  dressColor: RemoteAvatarDressColor;
  deskItems: RemoteAvatarDeskItem[];
}

export interface RemoteDeskDto {
  employeeId: string;
  displayName: string;
  designation: string;
  fullName: string;
  orgUnitId: string | null;
  status: RemoteDeskStatus;
  statusUpdatedAt: string;
  brbUntil: string | null;
  talkText: string | null;
  talkUntil: string | null;
  note: string | null;
  noteExpiresAt: string | null;
  reservedAt: string;
  avatar: AvatarPreferenceDto;
}

export interface OrgZoneDto {
  id: string;
  name: string;
  parentId: string | null;
  sortOrder: number;
}

export interface BoardSnapshotDto {
  version: number;
  serverNow: string;
  shift: {
    start: string;
    end: string;
    timezone: string;
  };
  zones: OrgZoneDto[];
  desks: RemoteDeskDto[];
}

export interface DeskMutationResultDto {
  desk: RemoteDeskDto | null;
  version: number;
}

export interface AvatarMutationResultDto {
  avatar: AvatarPreferenceDto;
  desk: RemoteDeskDto | null;
  version: number;
}

function pickRandom<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)]!;
}

export function buildDefaultMaleAvatar(): AvatarPreferenceDto {
  return {
    genderSet: 'male',
    hairStyle: pickRandom(MALE_HAIR_STYLES),
    hairColor: 'black',
    headCovering: pickRandom(MALE_HEAD_COVERINGS),
    dressStyle: pickRandom(MALE_DRESS_STYLES),
    dressColor: pickRandom(DRESS_COLORS),
    deskItems: [],
  };
}

function addDaysIso(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function parseHhMm(hhmm: string): { hour: number; minute: number } {
  const [hStr, mStr] = hhmm.split(':');
  const hour = Number(hStr);
  const minute = Number(mStr ?? 0);
  if (Number.isNaN(hour) || Number.isNaN(minute)) {
    return { hour: 18, minute: 30 };
  }
  return { hour, minute };
}

function zonedDateTimeToUtc(isoDate: string, hhmm: string, timezone: string): Date {
  const [year, month, day] = isoDate.split('-').map(Number);
  const { hour, minute } = parseHhMm(hhmm);
  const targetMinutes = hour * 60 + minute;

  let instant = new Date(Date.UTC(year!, (month ?? 1) - 1, day ?? 1, hour, minute, 0, 0));

  for (let i = 0; i < 2; i += 1) {
    const parts = getOrgZonedParts(instant, timezone);
    let dayDiff = 0;
    if (parts.dateStr > isoDate) {
      dayDiff = 1;
    } else if (parts.dateStr < isoDate) {
      dayDiff = -1;
    }
    const actualMinutes = parts.minutesSinceMidnight + dayDiff * 24 * 60;
    const diffMinutes = actualMinutes - targetMinutes;
    if (diffMinutes === 0) break;
    instant = new Date(instant.getTime() - diffMinutes * 60_000);
  }

  return instant;
}

export function computeNextShiftEndInstant(
  now: Date,
  timezone: string,
  workEnd: string,
): Date {
  const { dateStr: todayIso } = getOrgZonedParts(now, timezone);
  let candidate = zonedDateTimeToUtc(todayIso, workEnd, timezone);
  if (candidate.getTime() <= now.getTime()) {
    candidate = zonedDateTimeToUtc(addDaysIso(todayIso, 1), workEnd, timezone);
  }
  return candidate;
}

function mapAvatarPreference(pref?: AvatarPreference | null): AvatarPreferenceDto {
  if (!pref) {
    return {
      genderSet: 'male',
      hairStyle: 'medium',
      hairColor: 'black',
      headCovering: 'none',
      dressStyle: 'shirt',
      dressColor: 'navy',
      deskItems: [],
    };
  }
  const resolvedItems =
    Array.isArray(pref.deskItems) && pref.deskItems.length > 0
      ? [...pref.deskItems]
      : pref.deskItem
        ? [pref.deskItem]
        : [];
  return {
    genderSet: pref.genderSet,
    hairStyle: pref.hairStyle,
    hairColor: pref.hairColor,
    headCovering: pref.headCovering,
    dressStyle: pref.dressStyle,
    dressColor: pref.dressColor,
    deskItems: resolvedItems,
  };
}

const DESK_INCLUDE = {
  employee: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      employmentStatus: true,
      user: { select: { displayName: true } },
      designation: { select: { title: true } },
      avatarPreference: true,
    },
  },
  department: {
    select: {
      id: true,
      name: true,
      archivedAt: true,
    },
  },
  team: {
    select: {
      id: true,
      name: true,
      departmentId: true,
      archivedAt: true,
      department: {
        select: {
          id: true,
          name: true,
          archivedAt: true,
        },
      },
    },
  },
} as const;

type DeskRowWithRelations = Prisma.RemoteDeskGetPayload<{
  include: typeof DESK_INCLUDE;
}>;

function isUniqueConstraintError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'P2002'
  );
}

@Injectable()
export class RemoteWorkspaceService {
  constructor(private readonly prisma: PrismaService) {}

  private resolveOrgUnitId(row: DeskRowWithRelations): string | null {
    if (
      row.team &&
      row.team.archivedAt === null &&
      row.team.department &&
      row.team.department.archivedAt === null
    ) {
      return row.team.id;
    }
    if (row.department && row.department.archivedAt === null) {
      return row.department.id;
    }
    return null;
  }

  private mapDesk(row: DeskRowWithRelations, now: Date): RemoteDeskDto {
    const fullName = `${row.employee.firstName} ${row.employee.lastName}`.trim();
    const displayName = row.employee.user.displayName?.trim() || fullName;

    const isTalkActive = Boolean(
      row.talkText && row.talkUntil && row.talkUntil.getTime() > now.getTime(),
    );
    const isNoteActive = Boolean(
      row.note && (!row.noteExpiresAt || row.noteExpiresAt.getTime() > now.getTime()),
    );

    return {
      employeeId: row.employeeId,
      displayName,
      designation: row.employee.designation?.title ?? '',
      fullName,
      orgUnitId: this.resolveOrgUnitId(row),
      status: row.status,
      statusUpdatedAt: row.statusUpdatedAt.toISOString(),
      brbUntil: row.brbUntil ? row.brbUntil.toISOString() : null,
      talkText: isTalkActive ? row.talkText : null,
      talkUntil: isTalkActive && row.talkUntil ? row.talkUntil.toISOString() : null,
      note: isNoteActive ? row.note : null,
      noteExpiresAt:
        isNoteActive && row.noteExpiresAt ? row.noteExpiresAt.toISOString() : null,
      reservedAt: row.reservedAt.toISOString(),
      avatar: mapAvatarPreference(row.employee.avatarPreference),
    };
  }

  private buildLazyExpiryClears(
    existing: { talkUntil: Date | null; noteExpiresAt: Date | null },
    now: Date,
    options?: { skipTalk?: boolean; skipNote?: boolean },
  ): Prisma.RemoteDeskUpdateInput {
    const data: Prisma.RemoteDeskUpdateInput = {};
    if (!options?.skipTalk && existing.talkUntil && existing.talkUntil.getTime() <= now.getTime()) {
      data.talkText = null;
      data.talkUntil = null;
    }
    if (
      !options?.skipNote &&
      existing.noteExpiresAt &&
      existing.noteExpiresAt.getTime() <= now.getTime()
    ) {
      data.note = null;
      data.noteExpiresAt = null;
    }
    return data;
  }

  private async incrementWorkspaceVersion(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<number> {
    const meta = await tx.workspaceMeta.upsert({
      where: { organizationId },
      create: {
        organizationId,
        workspaceVersion: 1,
      },
      update: {
        workspaceVersion: { increment: 1 },
      },
      select: { workspaceVersion: true },
    });
    return meta.workspaceVersion;
  }

  private async readWorkspaceVersion(
    db: PrismaService | Prisma.TransactionClient,
    organizationId: string,
  ): Promise<number> {
    const meta = await db.workspaceMeta.findUnique({
      where: { organizationId },
      select: { workspaceVersion: true },
    });
    return meta?.workspaceVersion ?? 0;
  }

  private async requireEmployeeForCaller(
    db: PrismaService | Prisma.TransactionClient,
    caller: AuthenticatedUser,
  ) {
    const employee = await db.employee.findFirst({
      where: {
        organizationId: caller.organizationId,
        userId: caller.userId,
      },
      select: {
        id: true,
        organizationId: true,
        departmentId: true,
        employmentStatus: true,
        organization: {
          select: {
            timezone: true,
            settings: true,
          },
        },
      },
    });

    if (!employee) {
      throw new NotFoundException({
        code: 'EMPLOYEE_NOT_FOUND',
        message: 'Employee profile not found for current user',
      });
    }

    if (employee.employmentStatus !== 'active') {
      throw new ForbiddenException({
        code: 'EMPLOYEE_INACTIVE',
        message: 'Inactive employees cannot use a remote desk',
      });
    }

    return employee;
  }

  async getBoardSnapshot(
    organizationId: string,
    now: Date = new Date(),
  ): Promise<BoardSnapshotDto> {
    const [org, meta, deskRows] = await Promise.all([
      this.prisma.organization.findUnique({
        where: { id: organizationId },
        select: { timezone: true, settings: true },
      }),
      this.prisma.workspaceMeta.findUnique({
        where: { organizationId },
        select: { workspaceVersion: true },
      }),
      this.prisma.remoteDesk.findMany({
        where: { organizationId },
        orderBy: [{ reservedAt: 'asc' }, { employeeId: 'asc' }],
        include: DESK_INCLUDE,
      }),
    ]);

    if (!org) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Organization not found',
      });
    }

    const settings = normalizeOrgSettings(org.settings);
    const activeDesks = deskRows.filter((row) => row.employee.employmentStatus === 'active');

    const deptMap = new Map<string, { id: string; name: string }>();
    const teamMap = new Map<string, { id: string; name: string; departmentId: string }>();

    for (const row of activeDesks) {
      if (
        row.team &&
        row.team.archivedAt === null &&
        row.team.department &&
        row.team.department.archivedAt === null
      ) {
        deptMap.set(row.team.department.id, {
          id: row.team.department.id,
          name: row.team.department.name,
        });
        teamMap.set(row.team.id, {
          id: row.team.id,
          name: row.team.name,
          departmentId: row.team.department.id,
        });
      } else if (row.department && row.department.archivedAt === null) {
        deptMap.set(row.department.id, {
          id: row.department.id,
          name: row.department.name,
        });
      }
    }

    const sortedDepts = Array.from(deptMap.values()).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    const teamsByDept = new Map<string, Array<{ id: string; name: string; departmentId: string }>>();
    for (const team of teamMap.values()) {
      const list = teamsByDept.get(team.departmentId) ?? [];
      list.push(team);
      teamsByDept.set(team.departmentId, list);
    }

    const zones: OrgZoneDto[] = [];
    sortedDepts.forEach((dept, index) => {
      zones.push({
        id: dept.id,
        name: dept.name,
        parentId: null,
        sortOrder: index,
      });
    });

    for (const dept of sortedDepts) {
      const childTeams = (teamsByDept.get(dept.id) ?? []).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      childTeams.forEach((team, index) => {
        zones.push({
          id: team.id,
          name: team.name,
          parentId: dept.id,
          sortOrder: index,
        });
      });
    }

    return {
      version: meta?.workspaceVersion ?? 0,
      serverNow: now.toISOString(),
      shift: {
        start: settings.workStart,
        end: settings.workEnd,
        timezone: org.timezone,
      },
      zones,
      desks: activeDesks.map((row) => this.mapDesk(row, now)),
    };
  }

  async getPingSnapshotIfChanged(
    organizationId: string,
    clientVersion: number,
    now: Date = new Date(),
  ): Promise<BoardSnapshotDto | null> {
    const currentVersion = await this.readWorkspaceVersion(this.prisma, organizationId);
    if (currentVersion === clientVersion) {
      return null;
    }
    return this.getBoardSnapshot(organizationId, now);
  }

  private async readIdempotentReserveSnapshot(
    organizationId: string,
    employeeId: string,
    now: Date,
  ): Promise<DeskMutationResultDto | null> {
    const [existingDesk, avatarPref, version] = await Promise.all([
      this.prisma.remoteDesk.findUnique({
        where: { employeeId },
        include: DESK_INCLUDE,
      }),
      this.prisma.avatarPreference.findUnique({
        where: { employeeId },
      }),
      this.readWorkspaceVersion(this.prisma, organizationId),
    ]);

    if (!existingDesk) {
      return null;
    }

    const deskWithAvatar: DeskRowWithRelations = avatarPref
      ? {
          ...existingDesk,
          employee: {
            ...existingDesk.employee,
            avatarPreference: avatarPref,
          },
        }
      : existingDesk;

    return {
      desk: this.mapDesk(deskWithAvatar, now),
      version,
    };
  }

  private async runReserveTransaction(
    organizationId: string,
    employeeId: string,
    departmentId: string,
    timezone: string,
    now: Date,
  ): Promise<DeskMutationResultDto> {
    return this.prisma.$transaction(async (tx) => {
      const existingDesk = await tx.remoteDesk.findUnique({
        where: { employeeId },
        include: DESK_INCLUDE,
      });

      let avatarPref = await tx.avatarPreference.findUnique({
        where: { employeeId },
      });
      if (!avatarPref) {
        const defaults = buildDefaultMaleAvatar();
        avatarPref = await tx.avatarPreference.create({
          data: {
            employeeId,
            organizationId,
            genderSet: defaults.genderSet,
            hairStyle: defaults.hairStyle,
            hairColor: defaults.hairColor,
            headCovering: defaults.headCovering,
            dressStyle: defaults.dressStyle,
            dressColor: defaults.dressColor,
            deskItem: defaults.deskItems[0] ?? null,
            deskItems: defaults.deskItems,
          },
        });
      }

      if (existingDesk) {
        const version = await this.readWorkspaceVersion(tx, organizationId);
        const deskWithAvatar: DeskRowWithRelations = {
          ...existingDesk,
          employee: {
            ...existingDesk.employee,
            avatarPreference: avatarPref,
          },
        };
        return {
          desk: this.mapDesk(deskWithAvatar, now),
          version,
        };
      }

      const { dateStr: todayDateStr } = getOrgZonedParts(now, timezone);
      const attendance = await tx.attendanceRecord.findFirst({
        where: {
          organizationId,
          employeeId,
          workDate: new Date(`${todayDateStr}T00:00:00Z`),
        },
        select: {
          checkInAt: true,
          checkOutAt: true,
        },
      });

      if (!attendance || !attendance.checkInAt || attendance.checkOutAt) {
        throw new ConflictException({
          code: 'CHECK_IN_REQUIRED',
          message: 'Check in to EMS attendance for today before reserving a remote desk.',
        });
      }

      const activeTeamMembership = await tx.teamMember.findFirst({
        where: {
          organizationId,
          employeeId,
          removedAt: null,
          team: {
            archivedAt: null,
            departmentId,
          },
        },
        orderBy: [{ addedAt: 'asc' }],
        select: { teamId: true },
      });

      const createdDesk = await tx.remoteDesk.create({
        data: {
          employeeId,
          organizationId,
          departmentId,
          teamId: activeTeamMembership?.teamId ?? null,
          status: 'active',
          statusUpdatedAt: now,
          reservedAt: now,
        },
        include: DESK_INCLUDE,
      });

      const version = await this.incrementWorkspaceVersion(tx, organizationId);

      return {
        desk: this.mapDesk(createdDesk, now),
        version,
      };
    });
  }

  async reserveDesk(
    caller: AuthenticatedUser,
    now: Date = new Date(),
  ): Promise<DeskMutationResultDto> {
    const employee = await this.requireEmployeeForCaller(this.prisma, caller);
    const { organizationId, id: employeeId, departmentId } = employee;
    const timezone = employee.organization.timezone;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await this.runReserveTransaction(
          organizationId,
          employeeId,
          departmentId,
          timezone,
          now,
        );
      } catch (err) {
        if (!isUniqueConstraintError(err)) {
          throw err;
        }
        const existing = await this.readIdempotentReserveSnapshot(organizationId, employeeId, now);
        if (existing) {
          return existing;
        }
      }
    }

    return this.runReserveTransaction(organizationId, employeeId, departmentId, timezone, now);
  }

  async releaseDesk(caller: AuthenticatedUser): Promise<DeskMutationResultDto> {
    const employee = await this.requireEmployeeForCaller(this.prisma, caller);
    const { organizationId, id: employeeId } = employee;

    return this.prisma.$transaction(async (tx) => {
      const deleted = await tx.remoteDesk.deleteMany({
        where: {
          organizationId,
          employeeId,
        },
      });

      const version =
        deleted.count > 0
          ? await this.incrementWorkspaceVersion(tx, organizationId)
          : await this.readWorkspaceVersion(tx, organizationId);

      return {
        desk: null,
        version,
      };
    });
  }

  async updateStatus(
    caller: AuthenticatedUser,
    dto: UpdateRemoteStatusDto,
    now: Date = new Date(),
  ): Promise<DeskMutationResultDto> {
    const employee = await this.requireEmployeeForCaller(this.prisma, caller);
    const { organizationId, id: employeeId } = employee;

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.remoteDesk.findUnique({
        where: { employeeId },
        select: {
          employeeId: true,
          talkUntil: true,
          noteExpiresAt: true,
        },
      });

      if (!existing) {
        throw new ConflictException({
          code: 'DESK_NOT_RESERVED',
          message: 'Reserve a remote desk before updating your status.',
        });
      }

      const brbUntil =
        dto.status === 'brb' && dto.brbMinutes
          ? new Date(now.getTime() + dto.brbMinutes * 60_000)
          : null;

      const updated = await tx.remoteDesk.update({
        where: { employeeId },
        data: {
          ...this.buildLazyExpiryClears(existing, now),
          status: dto.status,
          statusUpdatedAt: now,
          brbUntil,
        },
        include: DESK_INCLUDE,
      });

      const version = await this.incrementWorkspaceVersion(tx, organizationId);
      return {
        desk: this.mapDesk(updated, now),
        version,
      };
    });
  }

  async putTalk(
    caller: AuthenticatedUser,
    dto: PutRemoteTalkDto,
    now: Date = new Date(),
  ): Promise<DeskMutationResultDto> {
    const employee = await this.requireEmployeeForCaller(this.prisma, caller);
    const { organizationId, id: employeeId } = employee;

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.remoteDesk.findUnique({
        where: { employeeId },
        select: {
          employeeId: true,
          talkUntil: true,
          noteExpiresAt: true,
        },
      });

      if (!existing) {
        throw new ConflictException({
          code: 'DESK_NOT_RESERVED',
          message: 'Reserve a remote desk before posting a talk bubble.',
        });
      }

      const updated = await tx.remoteDesk.update({
        where: { employeeId },
        data: {
          ...this.buildLazyExpiryClears(existing, now, { skipTalk: true }),
          talkText: dto.text,
          talkUntil: new Date(now.getTime() + dto.minutes * 60_000),
        },
        include: DESK_INCLUDE,
      });

      const version = await this.incrementWorkspaceVersion(tx, organizationId);
      return {
        desk: this.mapDesk(updated, now),
        version,
      };
    });
  }

  async clearTalk(
    caller: AuthenticatedUser,
    now: Date = new Date(),
  ): Promise<DeskMutationResultDto> {
    const employee = await this.requireEmployeeForCaller(this.prisma, caller);
    const { organizationId, id: employeeId } = employee;

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.remoteDesk.findUnique({
        where: { employeeId },
        select: {
          employeeId: true,
          talkUntil: true,
          noteExpiresAt: true,
        },
      });

      if (!existing) {
        throw new ConflictException({
          code: 'DESK_NOT_RESERVED',
          message: 'Reserve a remote desk before clearing your talk bubble.',
        });
      }

      const updated = await tx.remoteDesk.update({
        where: { employeeId },
        data: {
          ...this.buildLazyExpiryClears(existing, now, { skipTalk: true }),
          talkText: null,
          talkUntil: null,
        },
        include: DESK_INCLUDE,
      });

      const version = await this.incrementWorkspaceVersion(tx, organizationId);
      return {
        desk: this.mapDesk(updated, now),
        version,
      };
    });
  }

  async putNote(
    caller: AuthenticatedUser,
    dto: PutRemoteNoteDto,
    now: Date = new Date(),
  ): Promise<DeskMutationResultDto> {
    const employee = await this.requireEmployeeForCaller(this.prisma, caller);
    const { organizationId, id: employeeId } = employee;

    const settings = normalizeOrgSettings(employee.organization.settings);
    let noteExpiresAt: Date | null = null;
    if (dto.expiresIn === '1h') {
      noteExpiresAt = new Date(now.getTime() + 60 * 60_000);
    } else if (dto.expiresIn === '4h') {
      noteExpiresAt = new Date(now.getTime() + 4 * 60 * 60_000);
    } else if (dto.expiresIn === 'shift_end') {
      noteExpiresAt = computeNextShiftEndInstant(
        now,
        employee.organization.timezone,
        settings.workEnd,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.remoteDesk.findUnique({
        where: { employeeId },
        select: {
          employeeId: true,
          talkUntil: true,
          noteExpiresAt: true,
        },
      });

      if (!existing) {
        throw new ConflictException({
          code: 'DESK_NOT_RESERVED',
          message: 'Reserve a remote desk before saving a desk note.',
        });
      }

      const updated = await tx.remoteDesk.update({
        where: { employeeId },
        data: {
          ...this.buildLazyExpiryClears(existing, now, { skipNote: true }),
          note: dto.text,
          noteExpiresAt,
        },
        include: DESK_INCLUDE,
      });

      const version = await this.incrementWorkspaceVersion(tx, organizationId);
      return {
        desk: this.mapDesk(updated, now),
        version,
      };
    });
  }

  async clearNote(
    caller: AuthenticatedUser,
    now: Date = new Date(),
  ): Promise<DeskMutationResultDto> {
    const employee = await this.requireEmployeeForCaller(this.prisma, caller);
    const { organizationId, id: employeeId } = employee;

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.remoteDesk.findUnique({
        where: { employeeId },
        select: {
          employeeId: true,
          talkUntil: true,
          noteExpiresAt: true,
        },
      });

      if (!existing) {
        throw new ConflictException({
          code: 'DESK_NOT_RESERVED',
          message: 'Reserve a remote desk before clearing your desk note.',
        });
      }

      const updated = await tx.remoteDesk.update({
        where: { employeeId },
        data: {
          ...this.buildLazyExpiryClears(existing, now, { skipNote: true }),
          note: null,
          noteExpiresAt: null,
        },
        include: DESK_INCLUDE,
      });

      const version = await this.incrementWorkspaceVersion(tx, organizationId);
      return {
        desk: this.mapDesk(updated, now),
        version,
      };
    });
  }

  async getAvatar(caller: AuthenticatedUser): Promise<AvatarPreferenceDto> {
    const employee = await this.requireEmployeeForCaller(this.prisma, caller);
    const existing = await this.prisma.avatarPreference.findUnique({
      where: { employeeId: employee.id },
    });
    if (existing) {
      return mapAvatarPreference(existing);
    }

    const defaults = buildDefaultMaleAvatar();
    try {
      const created = await this.prisma.avatarPreference.create({
        data: {
          employeeId: employee.id,
          organizationId: employee.organizationId,
          genderSet: defaults.genderSet,
          hairStyle: defaults.hairStyle,
          hairColor: defaults.hairColor,
          headCovering: defaults.headCovering,
          dressStyle: defaults.dressStyle,
          dressColor: defaults.dressColor,
          deskItem: defaults.deskItems[0] ?? null,
          deskItems: defaults.deskItems,
        },
      });
      return mapAvatarPreference(created);
    } catch (err) {
      if (!isUniqueConstraintError(err)) {
        throw err;
      }
      const concurrent = await this.prisma.avatarPreference.findUniqueOrThrow({
        where: { employeeId: employee.id },
      });
      return mapAvatarPreference(concurrent);
    }
  }

  async putAvatar(
    caller: AuthenticatedUser,
    dto: PutRemoteAvatarDto,
    now: Date = new Date(),
  ): Promise<AvatarMutationResultDto> {
    const employee = await this.requireEmployeeForCaller(this.prisma, caller);
    const { organizationId, id: employeeId } = employee;

    return this.prisma.$transaction(async (tx) => {
      const saved = await tx.avatarPreference.upsert({
        where: { employeeId },
        create: {
          employeeId,
          organizationId,
          genderSet: dto.genderSet,
          hairStyle: dto.hairStyle,
          hairColor: dto.hairColor,
          headCovering: dto.headCovering,
          dressStyle: dto.dressStyle,
          dressColor: dto.dressColor,
          deskItem: dto.deskItems[0] ?? null,
          deskItems: dto.deskItems,
        },
        update: {
          genderSet: dto.genderSet,
          hairStyle: dto.hairStyle,
          hairColor: dto.hairColor,
          headCovering: dto.headCovering,
          dressStyle: dto.dressStyle,
          dressColor: dto.dressColor,
          deskItem: dto.deskItems[0] ?? null,
          deskItems: dto.deskItems,
        },
      });

      const existingDesk = await tx.remoteDesk.findUnique({
        where: { employeeId },
        include: DESK_INCLUDE,
      });

      if (existingDesk) {
        const version = await this.incrementWorkspaceVersion(tx, organizationId);
        const deskWithUpdatedAvatar: DeskRowWithRelations = {
          ...existingDesk,
          employee: {
            ...existingDesk.employee,
            avatarPreference: saved,
          },
        };
        return {
          avatar: mapAvatarPreference(saved),
          desk: this.mapDesk(deskWithUpdatedAvatar, now),
          version,
        };
      }

      const version = await this.readWorkspaceVersion(tx, organizationId);
      return {
        avatar: mapAvatarPreference(saved),
        desk: null,
        version,
      };
    });
  }
}
