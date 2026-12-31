import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import { hasPermission } from '../auth/permission.utils.js';
import { FOOD_ANNOUNCER_ROLE_NAME, isDepartmentHeadRole } from '../auth/role.utils.js';
import {
  getMonthStartIso,
  getOrgZonedParts,
  toIsoDateString,
} from '../attendance/absence.query.js';
import { DashboardRepository } from './dashboard.repository.js';
import type { EmployeeDashboardResponseDto } from './dto/employee-dashboard.response.dto.js';
import type { HrDashboardResponseDto } from './dto/hr-dashboard.response.dto.js';
import type { CompanyDashboardResponseDto } from './dto/company-dashboard.response.dto.js';
import type {
  DashboardRoleView,
  SummaryDashboardResponseDto,
} from './dto/summary-dashboard.response.dto.js';
import { computeCompanyDashboardMetrics } from './metrics/company.metrics.js';
import { computeEmployeeDashboardMetrics } from './metrics/employee.metrics.js';
import { computeHrDashboardMetrics } from './metrics/hr.metrics.js';

const SYSTEM_ROLE_SET = new Set([
  'super_admin',
  'hr_manager',
  'dept_head',
  'department_head',
  'employee',
  FOOD_ANNOUNCER_ROLE_NAME,
]);

@Injectable()
export class DashboardService {
  constructor(private readonly dashboardRepo: DashboardRepository) {}

  private hasCustomRole(caller: AuthenticatedUser): boolean {
    return caller.roles.some((role) => !SYSTEM_ROLE_SET.has(role));
  }

  private canViewCompanyDashboard(caller: AuthenticatedUser): boolean {
    return (
      caller.roles.includes('super_admin') ||
      hasPermission(caller, 'role.manage', 'org') ||
      (this.hasCustomRole(caller) &&
        (hasPermission(caller, 'org.settings.manage', 'org') ||
          hasPermission(caller, 'audit.read', 'org')))
    );
  }

  private canViewHrDashboard(caller: AuthenticatedUser): boolean {
    return (
      hasPermission(caller, 'dashboard.read', 'org') ||
      (this.hasCustomRole(caller) &&
        (hasPermission(caller, 'employee.read', 'org') ||
          hasPermission(caller, 'attendance.read', 'org') ||
          hasPermission(caller, 'user.read', 'org')))
    );
  }

  async getMyOverviewDashboard(
    organizationId: string,
    userId: string,
    now: Date = new Date(),
  ): Promise<EmployeeDashboardResponseDto> {
    const profile = await this.dashboardRepo.findEmployeeProfileByUserId(
      organizationId,
      userId,
    );
    if (!profile) {
      throw new NotFoundException({
        code: 'EMPLOYEE_NOT_FOUND',
        message: 'Employee profile not found for current user',
      });
    }

    const { dateStr: todayDateStr } = getOrgZonedParts(now, profile.timezone);
    const monthStart = getMonthStartIso(todayDateStr);

    const [
      holidayDates,
      monthAttendanceRows,
      firstCheckInDate,
      taskAssignments,
      openFeedbackCount,
      notifications,
      historyDoneCount,
    ] = await Promise.all([
      this.dashboardRepo.findHolidayDates(organizationId, monthStart, todayDateStr),
      this.dashboardRepo.findAttendanceInRange(
        organizationId,
        profile.id,
        monthStart,
        todayDateStr,
      ),
      this.dashboardRepo.findFirstCheckInDate(organizationId, profile.id),
      this.dashboardRepo.findTaskAssignments(organizationId, profile.id),
      this.dashboardRepo.countOpenFeedbackByUser(organizationId, userId),
      this.dashboardRepo.findRecentNotifications(organizationId, userId),
      this.dashboardRepo.countHistoryDone(organizationId, profile.employeeCode),
    ]);

    const todayAttendanceRow =
      monthAttendanceRows.find((row) => toIsoDateString(row.workDate) === todayDateStr) ?? null;

    return computeEmployeeDashboardMetrics({
      now,
      profile,
      holidayDates,
      monthAttendanceRows,
      todayAttendanceRow,
      firstCheckInDate,
      taskAssignments,
      historyDoneCount,
      openFeedbackCount,
      notifications,
    });
  }

  async getHrOverviewDashboard(
    caller: AuthenticatedUser,
    now: Date = new Date(),
  ): Promise<HrDashboardResponseDto> {
    if (!this.canViewHrDashboard(caller)) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'You do not have permission to access the HR overview dashboard',
      });
    }

    const org = await this.dashboardRepo.findOrganizationConfig(caller.organizationId);
    if (!org) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Organization not found',
      });
    }

    const { dateStr: todayDateStr } = getOrgZonedParts(now, org.timezone);
    const monthStart = getMonthStartIso(todayDateStr);

    const [
      departments,
      employees,
      holidayDates,
      monthAttendanceRows,
      firstCheckInByEmployee,
      taskAssignments,
      openFeedbackCount,
      auditLogs,
    ] = await Promise.all([
      this.dashboardRepo.findOrgDepartments(caller.organizationId),
      this.dashboardRepo.findOrgEmployeesForHrDashboard(caller.organizationId),
      this.dashboardRepo.findHolidayDates(caller.organizationId, monthStart, todayDateStr),
      this.dashboardRepo.findOrgAttendanceInRange(
        caller.organizationId,
        monthStart,
        todayDateStr,
      ),
      this.dashboardRepo.findOrgFirstCheckInDates(caller.organizationId),
      this.dashboardRepo.findOrgTaskAssignments(caller.organizationId),
      this.dashboardRepo.countOrgOpenFeedback(caller.organizationId),
      this.dashboardRepo.findRecentOrgAuditLogs(caller.organizationId),
    ]);

    return computeHrDashboardMetrics({
      now,
      timezone: org.timezone,
      settings: org.settings,
      departments,
      employees,
      holidayDates,
      monthAttendanceRows,
      firstCheckInByEmployee,
      taskAssignments,
      openFeedbackCount,
      auditLogs,
    });
  }

  async getCompanyDashboard(
    caller: AuthenticatedUser,
    now: Date = new Date(),
  ): Promise<CompanyDashboardResponseDto> {
    if (!this.canViewCompanyDashboard(caller)) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Only Super Admins or role administrators can access the company dashboard',
      });
    }

    const org = await this.dashboardRepo.findOrganizationConfig(caller.organizationId);
    if (!org) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Organization not found',
      });
    }

    const { dateStr: todayDateStr } = getOrgZonedParts(now, org.timezone);
    const monthStart = getMonthStartIso(todayDateStr);

    const [
      departments,
      employees,
      holidayDates,
      monthAttendanceRows,
      firstCheckInByEmployee,
      taskAssignments,
      feedbackByKind,
      auditLogs,
      activeTeamsCount,
      departmentsWithHead,
      pendingReviewsCount,
    ] = await Promise.all([
      this.dashboardRepo.findOrgDepartments(caller.organizationId),
      this.dashboardRepo.findOrgEmployeesForHrDashboard(caller.organizationId),
      this.dashboardRepo.findHolidayDates(caller.organizationId, monthStart, todayDateStr),
      this.dashboardRepo.findOrgAttendanceInRange(
        caller.organizationId,
        monthStart,
        todayDateStr,
      ),
      this.dashboardRepo.findOrgFirstCheckInDates(caller.organizationId),
      this.dashboardRepo.findOrgTaskAssignments(caller.organizationId),
      this.dashboardRepo.countOrgOpenFeedbackByKind(caller.organizationId),
      this.dashboardRepo.findRecentOrgAuditLogs(caller.organizationId),
      this.dashboardRepo.countActiveTeams(caller.organizationId),
      this.dashboardRepo.countDepartmentsWithHead(caller.organizationId),
      this.dashboardRepo.countPendingReviewsExcludingUser(
        caller.organizationId,
        caller.userId,
      ),
    ]);

    return computeCompanyDashboardMetrics({
      now,
      timezone: org.timezone,
      settings: org.settings,
      departments,
      employees,
      holidayDates,
      monthAttendanceRows,
      firstCheckInByEmployee,
      taskAssignments,
      openFeedbackCount: feedbackByKind.issues + feedbackByKind.suggestions,
      auditLogs,
      activeTeamsCount,
      departmentsWithHead,
      pendingReviewsCount,
      openIssuesCount: feedbackByKind.issues,
      openSuggestionsCount: feedbackByKind.suggestions,
    });
  }

  async getSummaryDashboard(
    caller: AuthenticatedUser,
    now: Date = new Date(),
  ): Promise<SummaryDashboardResponseDto> {
    const isSuperAdmin = this.canViewCompanyDashboard(caller);
    const isHrManager =
      !isSuperAdmin &&
      (caller.roles.includes('hr_manager') || this.canViewHrDashboard(caller));
    const isDeptHead =
      isDepartmentHeadRole(caller.roles) ||
      (!isSuperAdmin &&
        !isHrManager &&
        (hasPermission(caller, 'dashboard.read', 'department') ||
          (this.hasCustomRole(caller) &&
            (hasPermission(caller, 'team.read', 'department') ||
              hasPermission(caller, 'task.read', 'department') ||
              hasPermission(caller, 'attendance.read', 'department')))));

    const primaryRole: SummaryDashboardResponseDto['primaryRole'] = isSuperAdmin
      ? 'super_admin'
      : isHrManager
        ? 'hr_manager'
        : isDeptHead
          ? 'department_head'
          : 'employee';

    const availableViews: DashboardRoleView[] = [];
    if (isSuperAdmin) availableViews.push('company', 'hr');
    else if (isHrManager) availableViews.push('hr');
    if (isDeptHead) availableViews.push('team');
    availableViews.push('me');

    const tryGetMe = async (): Promise<EmployeeDashboardResponseDto | null> => {
      try {
        return await this.getMyOverviewDashboard(
          caller.organizationId,
          caller.userId,
          now,
        );
      } catch (err) {
        if (err instanceof NotFoundException) {
          return null;
        }
        throw err;
      }
    };

    if (isSuperAdmin) {
      const [company, me] = await Promise.all([
        this.getCompanyDashboard(caller, now),
        tryGetMe(),
      ]);
      return {
        primaryRole,
        availableViews,
        company,
        hr: null,
        me,
      };
    }

    if (isHrManager) {
      const [hr, me] = await Promise.all([
        this.getHrOverviewDashboard(caller, now),
        tryGetMe(),
      ]);
      return {
        primaryRole,
        availableViews,
        company: null,
        hr,
        me,
      };
    }

    const me = await tryGetMe();
    return {
      primaryRole,
      availableViews: me ? availableViews : availableViews.filter((v) => v !== 'me'),
      company: null,
      hr: null,
      me,
    };
  }
}
