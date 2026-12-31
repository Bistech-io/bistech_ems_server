import type { AuthenticatedUser } from '../auth/auth.guard.js';
import { computePercentDone } from './task-percent.util.js';
import {
  buildTicketScope,
  isTicketInScope,
  isTicketVisible,
  isWholeProjectInScope,
  ticketVisibleWhere,
} from './ticket-scope.js';

const caller = (roles: string[], permissions?: Record<string, string>): AuthenticatedUser => ({
  userId: 'me',
  organizationId: 'org',
  sessionId: 'session',
  roles,
  permissions,
});
const context = { employeeId: 'emp-me', departmentId: 'dept-a', headedDepartmentIds: ['dept-a'] };
const ticket = (over: object = {}) => ({
  createdBy: 'someone',
  departmentId: 'dept-b',
  project: null,
  assignments: [],
  ...over,
});

describe('ticket scope', () => {
  it('gives an employee only assigned tickets, created tickets and their own projects', () => {
    const scope = buildTicketScope(caller(['employee']), context);
    expect(isTicketInScope(scope, ticket())).toBe(false);
    expect(isTicketInScope(scope, ticket({ departmentId: 'dept-a' }))).toBe(false);
    expect(isTicketInScope(scope, ticket({ createdBy: 'me' }))).toBe(true);
    const mine = { employeeId: 'emp-me', status: 'todo' };
    expect(isTicketInScope(scope, ticket({ assignments: [mine] }))).toBe(true);
    // Taken off the ticket
    expect(
      isTicketInScope(scope, ticket({ assignments: [{ ...mine, status: 'cancelled' }] })),
    ).toBe(false);
    expect(
      isTicketInScope(scope, ticket({ project: { createdBy: 'me', departmentId: 'dept-b' } })),
    ).toBe(true);
  });

  it('gives a department head their department and every ticket of its projects', () => {
    const scope = buildTicketScope(caller(['dept_head']), context);
    expect(isTicketInScope(scope, ticket({ departmentId: 'dept-a' }))).toBe(true);
    expect(isTicketInScope(scope, ticket())).toBe(false);
    const project = { createdBy: 'someone', departmentId: 'dept-a' };
    expect(isTicketInScope(scope, ticket({ project }))).toBe(true);
    expect(isWholeProjectInScope(scope, project)).toBe(true);
    expect(isWholeProjectInScope(scope, { ...project, departmentId: 'dept-b' })).toBe(false);
  });

  it('shows an employee every ticket of their department without letting them change it', () => {
    const scope = buildTicketScope(caller(['employee']), context);
    const teammates = ticket({ departmentId: 'dept-a' });
    expect(isTicketVisible(scope, teammates)).toBe(true);
    expect(isTicketInScope(scope, teammates)).toBe(false);
    // Work of another department inside a project of theirs
    const project = { createdBy: 'someone', departmentId: 'dept-a' };
    expect(isTicketVisible(scope, ticket({ project }))).toBe(true);
    expect(isTicketInScope(scope, ticket({ project }))).toBe(false);
    expect(isTicketVisible(scope, ticket())).toBe(false);
    expect(ticketVisibleWhere(scope).OR).toEqual(
      expect.arrayContaining([
        { departmentId: 'dept-a' },
        { project: { is: { departmentId: 'dept-a' } } },
      ]),
    );
  });

  it('shows a person without a department only what is in their scope', () => {
    const scope = buildTicketScope(caller(['employee']), {
      employeeId: null,
      departmentId: null,
      headedDepartmentIds: [],
    });
    expect(isTicketVisible(scope, ticket())).toBe(false);
    expect(isTicketVisible(scope, ticket({ createdBy: 'me' }))).toBe(true);
    expect(JSON.stringify(ticketVisibleWhere(scope))).not.toContain('departmentId');
  });

  it('does not widen the scope for org-wide task.assign or task.read', () => {
    const scope = buildTicketScope(
      caller(['employee'], { 'task.assign': 'org', 'task.read': 'org' }),
      context,
    );
    expect(isTicketInScope(scope, ticket())).toBe(false);
    expect(isTicketInScope(buildTicketScope(caller(['super_admin']), context), ticket())).toBe(
      true,
    );
  });
});

describe('percent done', () => {
  it('uses the checklist, never above 90 before the ticket is done', () => {
    const done = { status: 'COMPLETED' };
    const open = { status: 'PENDING' };
    expect(computePercentDone('in_progress', [done, open])).toBe(50);
    expect(computePercentDone('in_review', [done, done])).toBe(90);
    expect(computePercentDone('done', [open])).toBe(100);
    expect(computePercentDone('todo', [done])).toBe(0);
    expect(computePercentDone('changes_requested', [])).toBe(60);
  });
});
