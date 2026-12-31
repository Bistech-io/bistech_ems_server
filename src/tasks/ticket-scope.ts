import type { Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import { hasPermission } from '../auth/permission.utils.js';
import { isDepartmentHeadRole, isGuestRole } from '../auth/role.utils.js';

/** Who the caller is, for deciding which tickets and projects they can change (FSD section 1). */
export interface TicketScope {
  userId: string;
  everything: boolean;
  employeeId: string | null;
  departmentId: string | null;
  headedDepartmentIds: string[];
}

export interface ScopedProject {
  createdBy: string;
  departmentId: string;
}

export interface ScopedTicket {
  createdBy: string;
  departmentId: string;
  project?: ScopedProject | null;
  assignments: Array<{ employeeId?: string; status?: string }>;
}

/** The project columns that every scope check needs. */
export const PROJECT_SCOPE_SELECT = { createdBy: true, departmentId: true } as const;

export function buildTicketScope(
  caller: AuthenticatedUser,
  context: {
    employeeId: string | null;
    departmentId: string | null;
    headedDepartmentIds: string[];
  },
): TicketScope {
  const isHead =
    isDepartmentHeadRole(caller.roles) || hasPermission(caller, 'task.manage', 'department');
  return {
    userId: caller.userId,
    // Guests see everything; AuthGuard refuses every write they try.
    everything: hasPermission(caller, 'task.manage', 'org') || isGuestRole(caller.roles),
    employeeId: context.employeeId,
    departmentId: context.departmentId,
    headedDepartmentIds: isHead ? context.headedDepartmentIds : [],
  };
}

/** Super Admin, the head of the owning department, or the person who created the project. */
export function isWholeProjectInScope(
  scope: TicketScope,
  project: ScopedProject | null | undefined,
): boolean {
  if (!project) return false;
  return (
    scope.everything ||
    project.createdBy === scope.userId ||
    scope.headedDepartmentIds.includes(project.departmentId)
  );
}

export function isTicketInScope(scope: TicketScope, ticket: ScopedTicket): boolean {
  return (
    scope.everything ||
    ticket.createdBy === scope.userId ||
    scope.headedDepartmentIds.includes(ticket.departmentId) ||
    isWholeProjectInScope(scope, ticket.project) ||
    (scope.employeeId !== null &&
      ticket.assignments.some(
        (a) => a.employeeId === scope.employeeId && a.status !== 'cancelled',
      ))
  );
}

/** The same rule as isTicketInScope, as a database filter. */
export function ticketScopeWhere(scope: TicketScope): Prisma.TaskWhereInput {
  if (scope.everything) return {};
  const heads = scope.headedDepartmentIds;
  return {
    OR: [
      { createdBy: scope.userId },
      { project: { is: { createdBy: scope.userId } } },
      ...(heads.length > 0
        ? [
            { departmentId: { in: heads } },
            { project: { is: { departmentId: { in: heads } } } },
          ]
        : []),
      ...(scope.employeeId
        ? [
            {
              assignments: {
                some: { employeeId: scope.employeeId, status: { not: 'cancelled' as const } },
              },
            },
          ]
        : []),
    ],
  };
}
