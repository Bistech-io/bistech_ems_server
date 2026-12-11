import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import type { PrismaService } from '../database/prisma.service.js';
import {
  buildDefaultMaleAvatar,
  computeNextShiftEndInstant,
  RemoteWorkspaceService,
} from './remote-workspace.service.js';

const ORG_ID = '11111111-1111-1111-1111-111111111111';
const USER_ID = '22222222-2222-2222-2222-222222222222';
const EMP_ID = '33333333-3333-3333-3333-333333333333';
const DEPT_ID = '44444444-4444-4444-4444-444444444444';
const TEAM_ID = '55555555-5555-5555-5555-555555555555';

const CALLER: AuthenticatedUser = {
  userId: USER_ID,
  organizationId: ORG_ID,
  sessionId: 'sess-1',
  roles: ['employee'],
};

const BASE_EMPLOYEE = {
  id: EMP_ID,
  organizationId: ORG_ID,
  departmentId: DEPT_ID,
  employmentStatus: 'active' as const,
  organization: {
    timezone: 'Asia/Dhaka',
    settings: { workStart: '10:00', workEnd: '18:30', graceMinutes: 15, weekendDays: [5, 6] },
  },
};

const DEFAULT_AVATAR_ROW = {
  employeeId: EMP_ID,
  organizationId: ORG_ID,
  genderSet: 'male' as const,
  hairStyle: 'medium' as const,
  hairColor: 'black' as const,
  headCovering: 'none' as const,
  dressStyle: 'shirt' as const,
  dressColor: 'navy' as const,
  deskItem: null,
  deskItems: [],
  updatedAt: new Date('2026-12-12T03:00:00.000Z'),
};

function makeDeskRow(overrides: Record<string, unknown> = {}) {
  return {
    employeeId: EMP_ID,
    organizationId: ORG_ID,
    departmentId: DEPT_ID,
    teamId: TEAM_ID,
    status: 'active',
    statusUpdatedAt: new Date('2026-12-12T04:00:00.000Z'),
    brbUntil: null,
    talkText: null,
    talkUntil: null,
    note: null,
    noteExpiresAt: null,
    reservedAt: new Date('2026-12-12T04:00:00.000Z'),
    updatedAt: new Date('2026-12-12T04:00:00.000Z'),
    employee: {
      id: EMP_ID,
      firstName: 'Saad',
      lastName: 'Ferozee',
      employmentStatus: 'active',
      user: { displayName: 'Saad Ferozee' },
      designation: { title: 'Software Engineer' },
      avatarPreference: DEFAULT_AVATAR_ROW,
    },
    department: { id: DEPT_ID, name: 'Engineering', archivedAt: null },
    team: {
      id: TEAM_ID,
      name: 'Backend',
      departmentId: DEPT_ID,
      archivedAt: null,
      department: { id: DEPT_ID, name: 'Engineering', archivedAt: null },
    },
    ...overrides,
  };
}

describe('RemoteWorkspaceService', () => {
  it('buildDefaultMaleAvatar always returns male-set options, black hair, and no desk item', () => {
    for (let i = 0; i < 20; i += 1) {
      const pref = buildDefaultMaleAvatar();
      expect(pref.genderSet).toBe('male');
      expect(['small', 'medium', 'big']).toContain(pref.hairStyle);
      expect(pref.hairColor).toBe('black');
      expect(['none', 'tupi', 'cap']).toContain(pref.headCovering);
      expect(['shirt', 'tshirt', 'panjabi']).toContain(pref.dressStyle);
      expect(pref.deskItems).toEqual([]);
    }
  });

  it('computeNextShiftEndInstant rolls to next day when shift end has already passed', () => {
    // 19:00 Asia/Dhaka = 13:00 UTC (shift end is 18:30 Asia/Dhaka = 12:30 UTC)
    const afterShift = new Date('2026-12-12T13:00:00.000Z');
    const nextEnd = computeNextShiftEndInstant(afterShift, 'Asia/Dhaka', '18:30');
    expect(nextEnd.toISOString()).toBe('2026-12-13T12:30:00.000Z');

    // 11:00 Asia/Dhaka = 05:00 UTC -> same-day 18:30 Asia/Dhaka = 12:30 UTC
    const beforeShift = new Date('2026-12-12T05:00:00.000Z');
    const sameDayEnd = computeNextShiftEndInstant(beforeShift, 'Asia/Dhaka', '18:30');
    expect(sameDayEnd.toISOString()).toBe('2026-12-12T12:30:00.000Z');
  });

  it('getBoardSnapshot returns hierarchy zones, active desks, and omits expired talk/notes', async () => {
    const now = new Date('2026-12-12T06:00:00.000Z');
    const prisma = {
      organization: {
        findUnique: vi.fn().mockResolvedValue({
          timezone: 'Asia/Dhaka',
          settings: { workStart: '10:00', workEnd: '18:30' },
        }),
      },
      workspaceMeta: {
        findUnique: vi.fn().mockResolvedValue({ workspaceVersion: 7 }),
      },
      remoteDesk: {
        findMany: vi.fn().mockResolvedValue([
          makeDeskRow({
            talkText: 'Expired bubble',
            talkUntil: new Date('2026-12-12T05:59:00.000Z'),
            note: 'Active note',
            noteExpiresAt: new Date('2026-12-12T08:00:00.000Z'),
          }),
        ]),
      },
    } as unknown as PrismaService;

    const service = new RemoteWorkspaceService(prisma);
    const snapshot = await service.getBoardSnapshot(ORG_ID, now);

    expect(snapshot.version).toBe(7);
    expect(snapshot.shift).toEqual({ start: '10:00', end: '18:30', timezone: 'Asia/Dhaka' });
    expect(snapshot.zones).toEqual([
      { id: DEPT_ID, name: 'Engineering', parentId: null, sortOrder: 0 },
      { id: TEAM_ID, name: 'Backend', parentId: DEPT_ID, sortOrder: 0 },
    ]);
    expect(snapshot.desks).toHaveLength(1);
    expect(snapshot.desks[0]).toMatchObject({
      employeeId: EMP_ID,
      displayName: 'Saad Ferozee',
      designation: 'Software Engineer',
      orgUnitId: TEAM_ID,
      talkText: null,
      talkUntil: null,
      note: 'Active note',
    });
  });

  it('reserveDesk rejects with 409 CHECK_IN_REQUIRED when no open attendance check-in exists', async () => {
    const tx = {
      remoteDesk: { findUnique: vi.fn().mockResolvedValue(null) },
      avatarPreference: {
        findUnique: vi.fn().mockResolvedValue(DEFAULT_AVATAR_ROW),
      },
      attendanceRecord: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
    };
    const prisma = {
      employee: { findFirst: vi.fn().mockResolvedValue(BASE_EMPLOYEE) },
      $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    } as unknown as PrismaService;

    const service = new RemoteWorkspaceService(prisma);
    await expect(
      service.reserveDesk(CALLER, new Date('2026-12-12T05:00:00.000Z')),
    ).rejects.toThrow(ConflictException);
  });

  it('reserveDesk creates desk + default avatar + increments version, and is idempotent on repeat', async () => {
    const now = new Date('2026-12-12T05:00:00.000Z');
    const createdDeskRow = makeDeskRow({ reservedAt: now, statusUpdatedAt: now });

    const createAvatar = vi.fn().mockResolvedValue(DEFAULT_AVATAR_ROW);
    const createDesk = vi.fn().mockResolvedValue(createdDeskRow);
    const upsertMeta = vi.fn().mockResolvedValue({ workspaceVersion: 1 });

    const txCreate = {
      remoteDesk: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: createDesk,
      },
      avatarPreference: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: createAvatar,
      },
      attendanceRecord: {
        findFirst: vi.fn().mockResolvedValue({ checkInAt: now, checkOutAt: null }),
      },
      teamMember: {
        findFirst: vi.fn().mockResolvedValue({ teamId: TEAM_ID }),
      },
      workspaceMeta: {
        upsert: upsertMeta,
      },
    };

    const prismaCreate = {
      employee: { findFirst: vi.fn().mockResolvedValue(BASE_EMPLOYEE) },
      $transaction: vi.fn(async (fn: (client: typeof txCreate) => Promise<unknown>) => fn(txCreate)),
    } as unknown as PrismaService;

    const service = new RemoteWorkspaceService(prismaCreate);
    const created = await service.reserveDesk(CALLER, now);

    expect(createAvatar).toHaveBeenCalledTimes(1);
    expect(createDesk).toHaveBeenCalledTimes(1);
    expect(upsertMeta).toHaveBeenCalledTimes(1);
    expect(created.version).toBe(1);
    expect(created.desk?.status).toBe('active');

    // Second call with existing desk is idempotent (no version bump)
    const txExisting = {
      remoteDesk: { findUnique: vi.fn().mockResolvedValue(createdDeskRow) },
      avatarPreference: { findUnique: vi.fn().mockResolvedValue(DEFAULT_AVATAR_ROW) },
      workspaceMeta: {
        findUnique: vi.fn().mockResolvedValue({ workspaceVersion: 1 }),
        upsert: vi.fn(),
      },
    };
    const prismaExisting = {
      employee: { findFirst: vi.fn().mockResolvedValue(BASE_EMPLOYEE) },
      $transaction: vi.fn(async (fn: (client: typeof txExisting) => Promise<unknown>) =>
        fn(txExisting),
      ),
    } as unknown as PrismaService;

    const repeatService = new RemoteWorkspaceService(prismaExisting);
    const repeated = await repeatService.reserveDesk(CALLER, now);
    expect(repeated.version).toBe(1);
    expect(txExisting.workspaceMeta.upsert).not.toHaveBeenCalled();
  });

  it('updateStatus sets brbUntil on brb and updates statusUpdatedAt; putTalk/putNote do not wake sleeping desk', async () => {
    const initialStatusAt = new Date('2026-12-11T04:00:00.000Z');
    const now = new Date('2026-12-12T06:00:00.000Z');
    const updateDesk = vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      makeDeskRow({
        status: (data.status as string) ?? 'active',
        statusUpdatedAt: (data.statusUpdatedAt as Date) ?? initialStatusAt,
        brbUntil: (data.brbUntil as Date | null) ?? null,
        talkText: (data.talkText as string | null) ?? null,
        talkUntil: (data.talkUntil as Date | null) ?? null,
      }),
    );

    const tx = {
      remoteDesk: {
        findUnique: vi.fn().mockResolvedValue({
          employeeId: EMP_ID,
          talkUntil: new Date('2026-12-12T05:00:00.000Z'), // expired -> lazily cleared
          noteExpiresAt: null,
        }),
        update: updateDesk,
      },
      workspaceMeta: {
        upsert: vi.fn().mockResolvedValue({ workspaceVersion: 3 }),
      },
    };
    const prisma = {
      employee: { findFirst: vi.fn().mockResolvedValue(BASE_EMPLOYEE) },
      $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    } as unknown as PrismaService;

    const service = new RemoteWorkspaceService(prisma);

    const brbRes = await service.updateStatus(CALLER, { status: 'brb', brbMinutes: 15 }, now);
    expect(updateDesk).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'brb',
          statusUpdatedAt: now,
          brbUntil: new Date('2026-12-12T06:15:00.000Z'),
          talkText: null,
          talkUntil: null,
        }),
      }),
    );
    expect(brbRes.version).toBe(3);

    updateDesk.mockClear();
    await service.putTalk(CALLER, { text: 'Need PR review', minutes: 10 }, now);
    const talkCallData = updateDesk.mock.calls[0]?.[0]?.data as Record<string, unknown>;
    expect(talkCallData.statusUpdatedAt).toBeUndefined();
    expect(talkCallData.talkText).toBe('Need PR review');
    expect(talkCallData.talkUntil).toEqual(new Date('2026-12-12T06:10:00.000Z'));

    updateDesk.mockClear();
    await service.putNote(CALLER, { text: 'Deploying', expiresIn: '1h' }, now);
    const noteCallData = updateDesk.mock.calls[0]?.[0]?.data as Record<string, unknown>;
    expect(noteCallData.statusUpdatedAt).toBeUndefined();
    expect(noteCallData.note).toBe('Deploying');
    expect(noteCallData.noteExpiresAt).toEqual(new Date('2026-12-12T07:00:00.000Z'));
  });

  it('putAvatar saves preferences and bumps version only when a desk is reserved', async () => {
    const now = new Date('2026-12-12T06:00:00.000Z');
    const upsertAvatar = vi.fn().mockResolvedValue({
      ...DEFAULT_AVATAR_ROW,
      genderSet: 'female',
      hairStyle: 'female_bun',
      headCovering: 'hijab',
      dressStyle: 'abaya',
      dressColor: 'maroon',
      deskItem: 'coffee_mug',
      deskItems: ['coffee_mug', 'clock', 'calendar'],
    });
    const upsertMeta = vi.fn().mockResolvedValue({ workspaceVersion: 9 });

    const txWithDesk = {
      avatarPreference: { upsert: upsertAvatar },
      remoteDesk: { findUnique: vi.fn().mockResolvedValue(makeDeskRow()) },
      workspaceMeta: { upsert: upsertMeta, findUnique: vi.fn() },
    };
    const prismaWithDesk = {
      employee: { findFirst: vi.fn().mockResolvedValue(BASE_EMPLOYEE) },
      $transaction: vi.fn(async (fn: (client: typeof txWithDesk) => Promise<unknown>) =>
        fn(txWithDesk),
      ),
    } as unknown as PrismaService;

    const service = new RemoteWorkspaceService(prismaWithDesk);
    const result = await service.putAvatar(
      CALLER,
      {
        genderSet: 'female',
        hairStyle: 'female_bun',
        hairColor: 'black',
        headCovering: 'hijab',
        dressStyle: 'abaya',
        dressColor: 'maroon',
        deskItems: ['coffee_mug', 'clock', 'calendar'],
      },
      now,
    );

    expect(upsertMeta).toHaveBeenCalledTimes(1);
    expect(result.version).toBe(9);
    expect(result.desk).not.toBeNull();
    expect(result.desk?.avatar).toEqual(result.avatar);
    expect(result.desk?.avatar).toMatchObject({
      genderSet: 'female',
      hairStyle: 'female_bun',
      headCovering: 'hijab',
      dressStyle: 'abaya',
      dressColor: 'maroon',
      deskItems: ['coffee_mug', 'clock', 'calendar'],
    });
  });

  it('recovers idempotently from P2002 race on getAvatar and reserveDesk', async () => {
    const now = new Date('2026-12-12T06:00:00.000Z');
    const createdDeskRow = makeDeskRow({ reservedAt: now, statusUpdatedAt: now });

    // 1. Concurrent getAvatar race
    const prismaGetAvatarRace = {
      employee: { findFirst: vi.fn().mockResolvedValue(BASE_EMPLOYEE) },
      avatarPreference: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockRejectedValue({ code: 'P2002' }),
        findUniqueOrThrow: vi.fn().mockResolvedValue(DEFAULT_AVATAR_ROW),
      },
    } as unknown as PrismaService;
    const avatarRes = await new RemoteWorkspaceService(prismaGetAvatarRace).getAvatar(CALLER);
    expect(avatarRes.genderSet).toBe('male');

    // 2. Concurrent reserveDesk race -> recovers idempotently with existing desk
    const prismaReserveRace = {
      employee: { findFirst: vi.fn().mockResolvedValue(BASE_EMPLOYEE) },
      $transaction: vi.fn().mockRejectedValue({ code: 'P2002' }),
      remoteDesk: { findUnique: vi.fn().mockResolvedValue(createdDeskRow) },
      avatarPreference: { findUnique: vi.fn().mockResolvedValue(DEFAULT_AVATAR_ROW) },
      workspaceMeta: { findUnique: vi.fn().mockResolvedValue({ workspaceVersion: 2 }) },
    } as unknown as PrismaService;

    const reserveRes = await new RemoteWorkspaceService(prismaReserveRace).reserveDesk(CALLER, now);
    expect(reserveRes.version).toBe(2);
    expect(reserveRes.desk?.employeeId).toBe(EMP_ID);
  });

  it('getPingSnapshotIfChanged returns null on matching version and snapshot on mismatch', async () => {
    const prismaSame = {
      workspaceMeta: { findUnique: vi.fn().mockResolvedValue({ workspaceVersion: 4 }) },
    } as unknown as PrismaService;
    const serviceSame = new RemoteWorkspaceService(prismaSame);
    expect(await serviceSame.getPingSnapshotIfChanged(ORG_ID, 4)).toBeNull();

    const prismaDiff = {
      organization: {
        findUnique: vi.fn().mockResolvedValue({
          timezone: 'Asia/Dhaka',
          settings: { workStart: '10:00', workEnd: '18:30' },
        }),
      },
      workspaceMeta: { findUnique: vi.fn().mockResolvedValue({ workspaceVersion: 5 }) },
      remoteDesk: { findMany: vi.fn().mockResolvedValue([]) },
    } as unknown as PrismaService;
    const serviceDiff = new RemoteWorkspaceService(prismaDiff);
    const snapshot = await serviceDiff.getPingSnapshotIfChanged(ORG_ID, 4);
    expect(snapshot).toMatchObject({ version: 5, desks: [], zones: [] });
  });
});
