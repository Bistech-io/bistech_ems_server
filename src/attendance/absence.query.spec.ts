import {
  buildAttendanceBoard,
  evaluateCheckInPunctuality,
  type OrgAttendanceSettings,
} from './absence.query.js';

const SETTINGS: OrgAttendanceSettings = {
  workStart: '09:00',
  graceMinutes: 15,
  workEnd: '18:00',
  weekendDays: [5, 6],
};

describe('evaluateCheckInPunctuality', () => {
  it('marks check-in at or before start + grace as present in org timezone', () => {
    const result = evaluateCheckInPunctuality(
      new Date('2026-11-18T03:10:00Z'),
      'Asia/Dhaka',
      SETTINGS,
    );

    expect(result).toEqual({
      workDate: '2026-11-18',
      status: 'present',
      lateMinutes: 0,
    });
  });

  it('marks check-in after start + grace as late with exact lateMinutes', () => {
    const result = evaluateCheckInPunctuality(
      new Date('2026-11-18T03:27:00Z'),
      'Asia/Dhaka',
      SETTINGS,
    );

    expect(result).toEqual({
      workDate: '2026-11-18',
      status: 'late',
      lateMinutes: 12,
    });
  });

  it('marks very first check-in after start + grace as first_day instead of late', () => {
    const result = evaluateCheckInPunctuality(
      new Date('2026-11-18T03:27:00Z'),
      'Asia/Dhaka',
      SETTINGS,
      true,
    );

    expect(result).toEqual({
      workDate: '2026-11-18',
      status: 'first_day',
      lateMinutes: 0,
    });
  });
});

describe('buildAttendanceBoard', () => {
  it('derives absence for past working days, excludes weekends/holidays, and marks today not_checked_in before workEnd', () => {
    const board = buildAttendanceBoard({
      now: new Date('2026-11-18T04:00:00Z'),
      timezone: 'Asia/Dhaka',
      settings: SETTINGS,
      from: '2026-11-13',
      to: '2026-11-18',
      joiningDate: '2026-11-01',
      exitDate: null,
      isEmployeeActive: true,
      holidayDates: new Set(['2026-11-16']),
      storedRows: [
        {
          id: 'rec-sun',
          workDate: new Date('2026-11-15T00:00:00Z'),
          checkInAt: new Date('2026-11-15T03:04:00Z'),
          status: 'present',
          source: 'web',
          lateMinutes: 0,
          note: null,
        },
      ],
      todayStoredRow: null,
    });

    expect(board.today.status).toBe('not_checked_in');
    expect(board.records).toHaveLength(2);
    expect(board.records[0]).toMatchObject({
      workDate: '2026-11-15',
      status: 'present',
      isDerived: false,
    });
    expect(board.records[1]).toMatchObject({
      workDate: '2026-11-17',
      status: 'absent',
      isDerived: true,
    });
    expect(board.summary).toEqual({
      presentDays: 1,
      lateDays: 0,
      absentDays: 1,
      expectedWorkingDays: 2,
      attendanceRatePercent: 50,
    });
  });

  it('marks today as absent once workEnd has passed with no record after first check-in date', () => {
    const board = buildAttendanceBoard({
      now: new Date('2026-11-18T13:00:00Z'),
      timezone: 'Asia/Dhaka',
      settings: SETTINGS,
      from: '2026-11-18',
      to: '2026-11-18',
      joiningDate: '2026-11-01',
      firstCheckInDate: '2026-11-01',
      exitDate: null,
      isEmployeeActive: true,
      holidayDates: new Set(),
      storedRows: [],
      todayStoredRow: null,
    });

    expect(board.today.status).toBe('absent');
    expect(board.records).toHaveLength(1);
    expect(board.records[0].isDerived).toBe(true);
    expect(board.summary.absentDays).toBe(1);
    expect(board.summary.attendanceRatePercent).toBe(0);
  });

  it('does not derive absences before the employee first check-in date even if joiningDate is earlier', () => {
    const board = buildAttendanceBoard({
      now: new Date('2026-11-18T04:00:00Z'),
      timezone: 'Asia/Dhaka',
      settings: SETTINGS,
      from: '2026-11-01',
      to: '2026-11-18',
      joiningDate: '2026-11-01',
      firstCheckInDate: '2026-11-18',
      exitDate: null,
      isEmployeeActive: true,
      holidayDates: new Set(),
      storedRows: [
        {
          id: 'rec-today',
          workDate: new Date('2026-11-18T00:00:00Z'),
          checkInAt: new Date('2026-11-18T03:05:00Z'),
          status: 'present',
          source: 'web',
          lateMinutes: 0,
          note: null,
        },
      ],
      todayStoredRow: {
        id: 'rec-today',
        workDate: new Date('2026-11-18T00:00:00Z'),
        checkInAt: new Date('2026-11-18T03:05:00Z'),
        status: 'present',
        source: 'web',
        lateMinutes: 0,
        note: null,
      },
    });

    expect(board.today.status).toBe('present');
    expect(board.records).toHaveLength(1);
    expect(board.records[0].workDate).toBe('2026-11-18');
    expect(board.summary).toEqual({
      presentDays: 1,
      lateDays: 0,
      absentDays: 0,
      expectedWorkingDays: 1,
      attendanceRatePercent: 100,
    });
  });

  it('does not derive absences when the employee has never checked in', () => {
    const board = buildAttendanceBoard({
      now: new Date('2026-11-18T13:00:00Z'),
      timezone: 'Asia/Dhaka',
      settings: SETTINGS,
      from: '2026-11-01',
      to: '2026-11-18',
      joiningDate: '2026-11-01',
      firstCheckInDate: null,
      exitDate: null,
      isEmployeeActive: true,
      holidayDates: new Set(),
      storedRows: [],
      todayStoredRow: null,
    });

    expect(board.today.status).toBe('not_checked_in');
    expect(board.records).toHaveLength(0);
    expect(board.summary).toEqual({
      presentDays: 0,
      lateDays: 0,
      absentDays: 0,
      expectedWorkingDays: 0,
      attendanceRatePercent: 100,
    });
  });

  it('respects dayOverrides for working weekend days and off weekdays', () => {
    // 2026-11-13 is Friday (default weekend), 2026-11-17 is Tuesday (default working day)
    const board = buildAttendanceBoard({
      now: new Date('2026-11-18T04:00:00Z'),
      timezone: 'Asia/Dhaka',
      settings: {
        ...SETTINGS,
        dayOverrides: {
          '2026-11-13': 'working',
          '2026-11-17': 'weekend',
        },
      },
      from: '2026-11-13',
      to: '2026-11-17',
      joiningDate: '2026-11-01',
      firstCheckInDate: '2026-11-01',
      exitDate: null,
      isEmployeeActive: true,
      holidayDates: new Set(),
      storedRows: [],
      todayStoredRow: null,
    });

    const dates = board.records.map((r) => r.workDate);
    expect(dates).toContain('2026-11-13'); // Friday overridden to working -> absent
    expect(dates).not.toContain('2026-11-17'); // Tuesday overridden to weekend -> excluded
  });

  it('returns the same records for a very long range as for a tight one, including stored rows outside the tracked window', () => {
    const row = (date: string, status: 'present' | 'absent') => ({
      id: `att-${date}`,
      workDate: new Date(`${date}T00:00:00Z`),
      checkInAt: status === 'present' ? new Date(`${date}T03:00:00Z`) : null,
      status,
      source: 'web' as const,
      lateMinutes: 0,
      note: null,
    });
    const input = {
      now: new Date('2026-11-18T14:00:00Z'),
      timezone: 'Asia/Dhaka',
      settings: SETTINGS,
      joiningDate: '2026-11-01',
      exitDate: null,
      isEmployeeActive: true,
      holidayDates: new Set<string>(),
      // Absent before the first check-in, and a row dated after today.
      storedRows: [
        row('2026-11-09', 'absent'),
        row('2026-11-16', 'present'),
        row('2026-11-19', 'absent'),
      ],
      todayStoredRow: null,
    };

    const wide = buildAttendanceBoard({ ...input, from: '2020-01-01', to: '2027-12-31' });
    const tight = buildAttendanceBoard({ ...input, from: '2026-11-09', to: '2026-11-19' });

    expect(wide).toEqual(tight);
    expect(wide.records.map((r) => `${r.workDate} ${r.status}`)).toEqual([
      '2026-11-09 absent',
      '2026-11-16 present',
      '2026-11-17 absent',
      '2026-11-18 absent',
      '2026-11-19 absent',
    ]);
  });
});
