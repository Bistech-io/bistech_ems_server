import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { vi } from 'vitest';
import type { AttendanceRepository } from './attendance.repository.js';
import { AttendanceService } from './attendance.service.js';

const ORG_ID = '11111111-1111-1111-1111-111111111111';
const USER_ID = '33333333-3333-3333-3333-333333333333';
const EMP_ID = '22222222-2222-2222-2222-222222222222';

function createMockRepo(overrides: Partial<AttendanceRepository> = {}): AttendanceRepository {
  return {
    findEmployeeContextByUserId: vi.fn().mockResolvedValue({
      organizationId: ORG_ID,
      timezone: 'Asia/Dhaka',
      settings: {
        workStart: '09:00',
        graceMinutes: 15,
        workEnd: '18:00',
        weekendDays: [5, 6],
      },
      employeeId: EMP_ID,
      employmentStatus: 'active',
      joiningDate: new Date('2026-11-01T00:00:00Z'),
      exitDate: null,
    }),
    findHolidayDates: vi.fn().mockResolvedValue([]),
    findRecordsInRange: vi.fn().mockResolvedValue([]),
    findRecordByDate: vi.fn().mockResolvedValue(null),
    findFirstCheckInDate: vi.fn().mockResolvedValue(null),
    findFirstCheckInDatesForEmployees: vi.fn().mockResolvedValue(new Map()),
    createWebCheckIn: vi.fn().mockImplementation(async (input) => ({
      id: 'att-1',
      workDate: new Date(`${input.workDateIso}T00:00:00Z`),
      checkInAt: input.checkInAt,
      status: input.status,
      source: 'web',
      lateMinutes: input.lateMinutes,
      note: input.note ?? null,
    })),
    ...overrides,
  } as unknown as AttendanceRepository;
}

describe('AttendanceService', () => {
  it('records check-in using server clock and returns created record', async () => {
    const createWebCheckIn = vi.fn().mockImplementation(async (input) => ({
      id: 'att-1',
      workDate: new Date(`${input.workDateIso}T00:00:00Z`),
      checkInAt: input.checkInAt,
      status: input.status,
      source: 'web',
      lateMinutes: input.lateMinutes,
      note: input.note ?? null,
    }));
    const repo = createMockRepo({ createWebCheckIn });
    const service = new AttendanceService(repo);
    const now = new Date('2026-11-18T03:05:00Z');

    const record = await service.checkIn(ORG_ID, USER_ID, { note: 'Desk 4' }, now);

    expect(record).toMatchObject({
      id: 'att-1',
      workDate: '2026-11-18',
      status: 'present',
      source: 'web',
      lateMinutes: 0,
      note: 'Desk 4',
      isDerived: false,
    });
    expect(createWebCheckIn).toHaveBeenCalledWith({
      organizationId: ORG_ID,
      employeeId: EMP_ID,
      workDateIso: '2026-11-18',
      checkInAt: now,
      status: 'present',
      lateMinutes: 0,
      note: 'Desk 4',
    });
  });

  it('throws 409 ALREADY_CHECKED_IN on second check-in same day', async () => {
    const repo = createMockRepo({
      findRecordByDate: vi.fn().mockResolvedValue({
        id: 'att-1',
        workDate: new Date('2026-11-18T00:00:00Z'),
        checkInAt: new Date('2026-11-18T03:05:00Z'),
        status: 'present',
        source: 'web',
        lateMinutes: 0,
        note: null,
      }),
    });
    const service = new AttendanceService(repo);

    await expect(
      service.checkIn(ORG_ID, USER_ID, {}, new Date('2026-11-18T03:20:00Z')),
    ).rejects.toThrow(ConflictException);
  });

  it('throws 404 when employee is not found for user in organization', async () => {
    const repo = createMockRepo({
      findEmployeeContextByUserId: vi.fn().mockResolvedValue(null),
    });
    const service = new AttendanceService(repo);

    await expect(
      service.getMyAttendanceBoard(ORG_ID, USER_ID, {}),
    ).rejects.toThrow(NotFoundException);
  });

  it('lists org-wide attendance with derived absences and status filter for HR', async () => {
    const repo = createMockRepo({
      findOrganizationConfig: vi.fn().mockResolvedValue({
        timezone: 'Asia/Dhaka',
        settings: {
          workStart: '09:00',
          graceMinutes: 15,
          workEnd: '18:00',
          weekendDays: [5, 6],
        },
      }),
      findScopedEmployeesForAttendance: vi.fn().mockResolvedValue([
        {
          id: EMP_ID,
          userId: USER_ID,
          employeeCode: 'BST-1001',
          firstName: 'Nadia',
          lastName: 'Rahman',
          employmentStatus: 'active',
          joiningDate: new Date('2026-11-01T00:00:00Z'),
          exitDate: null,
          department: { id: 'dept-1', name: 'Engineering' },
          designation: { id: 'desig-1', title: 'Engineer' },
        },
      ]),
      findRecordsInRangeForEmployees: vi.fn().mockResolvedValue([
        {
          id: 'att-1',
          employeeId: EMP_ID,
          workDate: new Date('2026-11-17T00:00:00Z'),
          checkInAt: new Date('2026-11-17T03:00:00Z'),
          checkOutAt: new Date('2026-11-17T11:30:00Z'),
          status: 'present',
          source: 'web',
          lateMinutes: 0,
          note: null,
        },
      ]),
      findFirstCheckInDatesForEmployees: vi
        .fn()
        .mockResolvedValue(new Map([[EMP_ID, new Date('2026-11-10T00:00:00Z')]])),
    });
    const service = new AttendanceService(repo);
    const hrCaller = {
      userId: 'hr-user',
      organizationId: ORG_ID,
      sessionId: 'sess-1',
      roles: ['hr_manager'],
    };

    const result = await service.listAttendance(
      hrCaller,
      { from: '2026-11-16', to: '2026-11-17', page: 1, limit: 20 },
      new Date('2026-11-18T04:00:00Z'),
    );

    expect(result.meta.total).toBe(2);
    expect(result.items[0]).toMatchObject({
      workDate: '2026-11-17',
      checkInAt: '2026-11-17T03:00:00.000Z',
      checkOutAt: '2026-11-17T11:30:00.000Z',
      status: 'present',
      isDerived: false,
    });
    expect(result.items[1]).toMatchObject({
      workDate: '2026-11-16',
      status: 'absent',
      isDerived: true,
    });
  });

  it('computes attendance summary grouped by day', async () => {
    const repo = createMockRepo({
      findOrganizationConfig: vi.fn().mockResolvedValue({
        timezone: 'Asia/Dhaka',
        settings: {
          workStart: '09:00',
          graceMinutes: 15,
          workEnd: '18:00',
          weekendDays: [5, 6],
        },
      }),
      findScopedEmployeesForAttendance: vi.fn().mockResolvedValue([
        {
          id: EMP_ID,
          userId: USER_ID,
          employeeCode: 'BST-1001',
          firstName: 'Nadia',
          lastName: 'Rahman',
          employmentStatus: 'active',
          joiningDate: new Date('2026-11-01T00:00:00Z'),
          exitDate: null,
          department: { id: 'dept-1', name: 'Engineering' },
          designation: { id: 'desig-1', title: 'Engineer' },
        },
      ]),
      findRecordsInRangeForEmployees: vi.fn().mockResolvedValue([
        {
          id: 'att-1',
          employeeId: EMP_ID,
          workDate: new Date('2026-11-17T00:00:00Z'),
          checkInAt: new Date('2026-11-17T03:30:00Z'),
          status: 'late',
          source: 'web',
          lateMinutes: 15,
          note: null,
        },
      ]),
    });
    const service = new AttendanceService(repo);
    const hrCaller = {
      userId: 'hr-user',
      organizationId: ORG_ID,
      sessionId: 'sess-1',
      roles: ['hr_manager'],
    };

    const summary = await service.getAttendanceSummary(
      hrCaller,
      { groupBy: 'day', from: '2026-11-17', to: '2026-11-17' },
      new Date('2026-11-18T04:00:00Z'),
    );

    expect(summary.totals).toEqual({
      presentCount: 0,
      lateCount: 1,
      absentCount: 0,
      expectedCount: 1,
      attendanceRatePercent: 100,
    });
    expect(summary.buckets).toHaveLength(1);
    expect(summary.buckets[0].period).toBe('2026-11-17');
  });

  it('returns 404 when employee requests another employee attendance record by id', async () => {
    const repo = createMockRepo({
      findHeadedDepartmentIds: vi.fn().mockResolvedValue({
        ownEmployeeId: 'other-emp-id',
        headedDepartmentIds: [],
      }),
      findStoredRecordById: vi.fn().mockResolvedValue({
        id: 'att-1',
        employeeId: EMP_ID,
        workDate: new Date('2026-11-17T00:00:00Z'),
        checkInAt: new Date('2026-11-17T03:00:00Z'),
        status: 'present',
        source: 'web',
        lateMinutes: 0,
        note: null,
        employee: {
          id: EMP_ID,
          userId: USER_ID,
          employeeCode: 'BST-1001',
          firstName: 'Nadia',
          lastName: 'Rahman',
          department: { id: 'dept-1', name: 'Engineering' },
          designation: { id: 'desig-1', title: 'Engineer' },
        },
      }),
    });
    const service = new AttendanceService(repo);
    const empCaller = {
      userId: 'other-user',
      organizationId: ORG_ID,
      sessionId: 'sess-2',
      roles: ['employee'],
    };

    await expect(service.getAttendanceById(empCaller, 'att-1')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('records check-out for checked-in employee and returns updated record', async () => {
    const checkInAt = new Date('2026-11-18T03:05:00Z');
    const checkOutAt = new Date('2026-11-18T12:30:00Z');
    const recordWebCheckOut = vi.fn().mockResolvedValue({
      id: 'att-1',
      workDate: new Date('2026-11-18T00:00:00Z'),
      checkInAt,
      checkOutAt,
      status: 'present',
      source: 'web',
      lateMinutes: 0,
      note: 'Wrapping up',
    });

    const repo = createMockRepo({
      findRecordByDate: vi.fn().mockResolvedValue({
        id: 'att-1',
        workDate: new Date('2026-11-18T00:00:00Z'),
        checkInAt,
        checkOutAt: null,
        status: 'present',
        source: 'web',
        lateMinutes: 0,
        note: null,
      }),
      recordWebCheckOut,
    });
    const service = new AttendanceService(repo);

    const result = await service.checkOut(ORG_ID, USER_ID, { note: 'Wrapping up' }, checkOutAt);

    expect(result).toMatchObject({
      id: 'att-1',
      workDate: '2026-11-18',
      checkInAt: checkInAt.toISOString(),
      checkOutAt: checkOutAt.toISOString(),
      status: 'present',
      note: 'Wrapping up',
      isDerived: false,
    });
    expect(recordWebCheckOut).toHaveBeenCalledWith({
      id: 'att-1',
      checkOutAt,
      note: 'Wrapping up',
    });
  });

  it('throws 409 NOT_CHECKED_IN on check-out when no check-in exists today', async () => {
    const repo = createMockRepo({ findRecordByDate: vi.fn().mockResolvedValue(null) });
    const service = new AttendanceService(repo);

    await expect(
      service.checkOut(ORG_ID, USER_ID, {}, new Date('2026-11-18T12:30:00Z')),
    ).rejects.toThrow(ConflictException);
  });

  it('throws 409 ALREADY_CHECKED_OUT on second check-out same day', async () => {
    const repo = createMockRepo({
      findRecordByDate: vi.fn().mockResolvedValue({
        id: 'att-1',
        workDate: new Date('2026-11-18T00:00:00Z'),
        checkInAt: new Date('2026-11-18T03:05:00Z'),
        checkOutAt: new Date('2026-11-18T12:00:00Z'),
        status: 'present',
        source: 'web',
        lateMinutes: 0,
        note: null,
      }),
    });
    const service = new AttendanceService(repo);

    await expect(
      service.checkOut(ORG_ID, USER_ID, {}, new Date('2026-11-18T12:30:00Z')),
    ).rejects.toThrow(ConflictException);
  });

  it('throws 403 EMPLOYEE_INACTIVE when inactive employee attempts check-out', async () => {
    const repo = createMockRepo({
      findEmployeeContextByUserId: vi.fn().mockResolvedValue({
        organizationId: ORG_ID,
        timezone: 'Asia/Dhaka',
        settings: {},
        allowedOfficeIps: [],
        employeeId: EMP_ID,
        employmentStatus: 'inactive',
        joiningDate: new Date('2026-11-01T00:00:00Z'),
        exitDate: null,
      }),
    });
    const service = new AttendanceService(repo);

    await expect(
      service.checkOut(ORG_ID, USER_ID, {}, new Date('2026-11-18T12:30:00Z')),
    ).rejects.toThrow(ForbiddenException);
  });

  it('blocks check-in and check-out with 403 OUTSIDE_OFFICE_NETWORK when client IP is not in allowedOfficeIps', async () => {
    const repo = createMockRepo({
      findEmployeeContextByUserId: vi.fn().mockResolvedValue({
        organizationId: ORG_ID,
        timezone: 'Asia/Dhaka',
        settings: {
          workStart: '09:00',
          graceMinutes: 15,
          workEnd: '18:00',
          weekendDays: [5, 6],
        },
        allowedOfficeIps: ['203.0.113.42', '103.45.20.0/24'],
        employeeId: EMP_ID,
        employmentStatus: 'active',
        joiningDate: new Date('2026-11-01T00:00:00Z'),
        exitDate: null,
      }),
    });
    const service = new AttendanceService(repo);

    await expect(
      service.checkIn(ORG_ID, USER_ID, {}, new Date('2026-11-18T03:05:00Z'), '198.51.100.99'),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'OUTSIDE_OFFICE_NETWORK' }),
    });

    await expect(
      service.checkOut(ORG_ID, USER_ID, {}, new Date('2026-11-18T12:30:00Z'), '198.51.100.99'),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'OUTSIDE_OFFICE_NETWORK' }),
    });
  });

  it('allows check-in from an allowed office IP and reports networkStatus in getMyAttendanceBoard', async () => {
    const createWebCheckIn = vi.fn().mockImplementation(async (input) => ({
      id: 'att-ip-1',
      workDate: new Date(`${input.workDateIso}T00:00:00Z`),
      checkInAt: input.checkInAt,
      status: input.status,
      source: 'web',
      lateMinutes: input.lateMinutes,
      note: input.note ?? null,
    }));
    const repo = createMockRepo({
      findEmployeeContextByUserId: vi.fn().mockResolvedValue({
        organizationId: ORG_ID,
        timezone: 'Asia/Dhaka',
        settings: {
          workStart: '09:00',
          graceMinutes: 15,
          workEnd: '18:00',
          weekendDays: [5, 6],
        },
        allowedOfficeIps: ['203.0.113.0/24'],
        employeeId: EMP_ID,
        employmentStatus: 'active',
        joiningDate: new Date('2026-11-01T00:00:00Z'),
        exitDate: null,
      }),
      createWebCheckIn,
    });
    const service = new AttendanceService(repo);
    const now = new Date('2026-11-18T03:05:00Z');

    await service.checkIn(ORG_ID, USER_ID, {}, now, '203.0.113.77');
    expect(createWebCheckIn).toHaveBeenCalledWith(
      expect.objectContaining({ checkInIp: '203.0.113.77' }),
    );

    const insideBoard = await service.getMyAttendanceBoard(
      ORG_ID,
      USER_ID,
      {},
      now,
      '203.0.113.77',
    );
    expect(insideBoard.networkStatus).toEqual({ isRestricted: true, isAllowed: true });

    const outsideBoard = await service.getMyAttendanceBoard(
      ORG_ID,
      USER_ID,
      {},
      now,
      '198.51.100.12',
    );
    expect(outsideBoard.networkStatus).toEqual({ isRestricted: true, isAllowed: false });
  });

  it('marks very first check-in after cutoff as first_day and subsequent late check-ins as late', async () => {
    const lateInstant = new Date('2026-11-18T03:27:00Z'); // 09:27 Asia/Dhaka (12m after 09:15 cutoff)

    const firstRepo = createMockRepo({
      findFirstCheckInDate: vi.fn().mockResolvedValue(null),
    });
    const firstService = new AttendanceService(firstRepo);
    const firstRecord = await firstService.checkIn(ORG_ID, USER_ID, {}, lateInstant);
    expect(firstRecord.status).toBe('first_day');
    expect(firstRecord.lateMinutes).toBe(0);

    const repeatRepo = createMockRepo({
      findFirstCheckInDate: vi.fn().mockResolvedValue(new Date('2026-11-10T00:00:00Z')),
    });
    const repeatService = new AttendanceService(repeatRepo);
    const repeatRecord = await repeatService.checkIn(ORG_ID, USER_ID, {}, lateInstant);
    expect(repeatRecord.status).toBe('late');
    expect(repeatRecord.lateMinutes).toBe(12);
  });

  it('does not emit attendance.late or attendance.late_pattern notifications on late check-in', async () => {
    const lateInstant = new Date('2026-11-18T03:27:00Z'); // 09:27 Asia/Dhaka
    const upsertNotif = vi.fn().mockResolvedValue({});
    const createManyNotifs = vi.fn().mockResolvedValue({ count: 0 });

    const repo = createMockRepo({
      findFirstCheckInDate: vi.fn().mockResolvedValue(new Date('2026-11-01T00:00:00Z')),
      findRecordsInRange: vi.fn().mockResolvedValue([
        { id: 'r1', workDate: new Date('2026-11-02T00:00:00Z'), checkInAt: new Date(), status: 'late', source: 'web', lateMinutes: 10, note: null },
        { id: 'r2', workDate: new Date('2026-11-10T00:00:00Z'), checkInAt: new Date(), status: 'late', source: 'web', lateMinutes: 8, note: null },
        { id: 'att-1', workDate: new Date('2026-11-18T00:00:00Z'), checkInAt: lateInstant, status: 'late', source: 'web', lateMinutes: 12, note: null },
      ]),
    });

    const prismaMock = {
      employee: {
        findFirst: vi.fn().mockResolvedValue({
          firstName: 'Tariq',
          lastName: 'Hasan',
          department: { headEmployee: { userId: 'head-user-1' } },
        }),
      },
      user: {
        findMany: vi.fn().mockResolvedValue([{ id: 'hr-user-1' }]),
      },
      notification: { upsert: upsertNotif, createMany: createManyNotifs },
    };

    const service = new AttendanceService(repo, prismaMock as never);
    const record = await service.checkIn(ORG_ID, USER_ID, {}, lateInstant);

    expect(record.status).toBe('late');
    expect(record.lateMinutes).toBe(12);
    expect(upsertNotif).not.toHaveBeenCalled();
    expect(createManyNotifs).not.toHaveBeenCalled();
  });

  it('checkOut deletes reserved remote desk and increments workspaceVersion in the same transaction', async () => {
    const checkInTime = new Date('2026-11-18T03:05:00Z');
    const checkOutTime = new Date('2026-11-18T12:15:00Z');
    const recordWebCheckOut = vi.fn().mockResolvedValue({
      id: 'att-1',
      workDate: new Date('2026-11-18T00:00:00Z'),
      checkInAt: checkInTime,
      checkOutAt: checkOutTime,
      status: 'present',
      source: 'web',
      lateMinutes: 0,
      note: null,
    });
    const repo = createMockRepo({
      findRecordByDate: vi.fn().mockResolvedValue({
        id: 'att-1',
        workDate: new Date('2026-11-18T00:00:00Z'),
        checkInAt: checkInTime,
        checkOutAt: null,
        status: 'present',
        source: 'web',
        lateMinutes: 0,
        note: null,
      }),
      recordWebCheckOut,
    });

    const deleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const upsert = vi.fn().mockResolvedValue({ workspaceVersion: 2 });
    const prismaMock = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          remoteDesk: { deleteMany },
          workspaceMeta: { upsert },
        }),
      ),
    };

    const service = new AttendanceService(repo, prismaMock as never);
    const result = await service.checkOut(ORG_ID, USER_ID, {}, checkOutTime);

    expect(result.checkOutAt).toBe(checkOutTime.toISOString());
    expect(recordWebCheckOut).toHaveBeenCalledTimes(1);
    expect(deleteMany).toHaveBeenCalledWith({
      where: { organizationId: ORG_ID, employeeId: EMP_ID },
    });
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: ORG_ID },
      }),
    );
  });

  it('limits first check-in dates to the employees the caller may see', async () => {
    const findFirstCheckInDatesInScope = vi
      .fn()
      .mockResolvedValue([{ employeeId: EMP_ID, workDate: new Date('2026-11-17T00:00:00Z') }]);
    const repo = createMockRepo({
      findFirstCheckInDatesInScope,
      findHeadedDepartmentIds: vi.fn().mockResolvedValue({
        ownEmployeeId: EMP_ID,
        headedDepartmentIds: ['dept-1'],
      }),
    });
    const service = new AttendanceService(repo);
    const base = { userId: USER_ID, organizationId: ORG_ID, sessionId: 'sess-1' };

    await expect(
      service.listFirstCheckIns({ ...base, roles: ['employee'] }, { employeeId: 'other-emp' }),
    ).resolves.toEqual([{ employeeId: EMP_ID, firstCheckInDate: '2026-11-17' }]);
    expect(findFirstCheckInDatesInScope).toHaveBeenLastCalledWith(ORG_ID, {
      employeeId: 'other-emp',
      allowedDepartmentIds: undefined,
      ownEmployeeId: EMP_ID,
    });

    await service.listFirstCheckIns({ ...base, roles: ['dept_head'] }, {});
    expect(findFirstCheckInDatesInScope).toHaveBeenLastCalledWith(ORG_ID, {
      employeeId: undefined,
      allowedDepartmentIds: ['dept-1'],
      ownEmployeeId: EMP_ID,
    });

    await service.listFirstCheckIns({ ...base, roles: ['hr_manager'] }, {});
    expect(findFirstCheckInDatesInScope).toHaveBeenLastCalledWith(ORG_ID, {
      employeeId: undefined,
      allowedDepartmentIds: undefined,
      ownEmployeeId: undefined,
    });
  });
});
