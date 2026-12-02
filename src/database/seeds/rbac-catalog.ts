import { PermissionScope } from '@prisma/client';

export interface PermissionSeedDefinition {
  key: string;
  description: string;
}

export interface RoleSeedDefinition {
  name: string;
  description: string;
  isSystem: boolean;
  permissions: Array<{ key: string; scope: PermissionScope }>;
}

export const PERMISSIONS: PermissionSeedDefinition[] = [
  { key: 'user.read', description: 'Read users and their profile details' },
  { key: 'user.manage', description: 'Manage users, invites, and account statuses' },
  { key: 'role.manage', description: 'Assign and manage user roles' },
  { key: 'audit.read', description: 'Read system audit logs' },
  { key: 'org.settings.manage', description: 'Manage organization settings and configuration' },
  { key: 'employee.read', description: 'Read employee directory and public profile information' },
  { key: 'employee.read.sensitive', description: 'Read sensitive employee profile details' },
  { key: 'employee.create', description: 'Create and onboard new employees' },
  { key: 'employee.update', description: 'Update employee records' },
  { key: 'employee.status.manage', description: 'Deactivate or reactivate employees' },
  { key: 'employee.history.read', description: 'Read employee employment history' },
  { key: 'org.structure.read', description: 'Read organization structure including departments and designations' },
  { key: 'org.structure.manage', description: 'Manage departments, designations, and holidays' },
  { key: 'department.head.assign', description: 'Assign or change department heads' },
  { key: 'attendance.self', description: 'Check in and view own attendance records' },
  { key: 'attendance.read', description: 'Read attendance records within allowed scope' },
  { key: 'attendance.correct', description: 'Submit HR attendance corrections' },
  { key: 'task.create.self', description: 'Create personal tasks assigned to oneself' },
  { key: 'task.assign', description: 'Assign tasks to individuals or teams' },
  { key: 'task.read', description: 'Read tasks within allowed scope' },
  { key: 'task.board.team', description: 'View team task board' },
  { key: 'task.board.department', description: 'View department task board' },
  { key: 'task.work', description: 'Work on, submit, and transition assigned tasks' },
  { key: 'task.comment', description: 'Comment on tasks within allowed scope' },
  { key: 'task.review', description: 'Review task submissions (approve / request changes)' },
  { key: 'task.manage', description: 'Manage and cancel tasks' },
  { key: 'team.read', description: 'Read team information and members' },
  { key: 'team.manage', description: 'Create and manage teams and member assignments' },
  { key: 'dashboard.read', description: 'Access dashboards within allowed scope' },
  { key: 'feedback.submit', description: 'Submit feedback, suggestions, or issues' },
  { key: 'feedback.read', description: 'Read feedback within allowed scope' },
  { key: 'feedback.manage', description: 'Triage and resolve feedback items' },
];

export const ROLE_DEFINITIONS: RoleSeedDefinition[] = [
  {
    name: 'super_admin',
    description: 'System Super Administrator with full organization access',
    isSystem: true,
    permissions: PERMISSIONS.map((p) => ({ key: p.key, scope: PermissionScope.org })),
  },
  {
    name: 'hr_manager',
    description: 'Human Resources Manager',
    isSystem: true,
    permissions: [
      { key: 'employee.read', scope: PermissionScope.org },
      { key: 'employee.read.sensitive', scope: PermissionScope.org },
      { key: 'employee.create', scope: PermissionScope.org },
      { key: 'employee.update', scope: PermissionScope.org },
      { key: 'employee.status.manage', scope: PermissionScope.org },
      { key: 'employee.history.read', scope: PermissionScope.org },
      { key: 'org.structure.read', scope: PermissionScope.org },
      { key: 'org.structure.manage', scope: PermissionScope.org },
      { key: 'org.settings.manage', scope: PermissionScope.org },
      { key: 'department.head.assign', scope: PermissionScope.org },
      { key: 'attendance.self', scope: PermissionScope.own },
      { key: 'attendance.read', scope: PermissionScope.org },
      { key: 'attendance.correct', scope: PermissionScope.org },
      { key: 'task.create.self', scope: PermissionScope.own },
      { key: 'task.assign', scope: PermissionScope.org },
      { key: 'task.read', scope: PermissionScope.org },
      { key: 'task.work', scope: PermissionScope.own },
      { key: 'task.comment', scope: PermissionScope.org },
      { key: 'team.read', scope: PermissionScope.org },
      { key: 'dashboard.read', scope: PermissionScope.org },
      { key: 'feedback.submit', scope: PermissionScope.own },
      { key: 'feedback.read', scope: PermissionScope.org },
      { key: 'feedback.manage', scope: PermissionScope.org },
    ],
  },
  {
    name: 'dept_head',
    description: 'Department Head',
    isSystem: true,
    permissions: [
      { key: 'employee.read', scope: PermissionScope.department },
      { key: 'org.structure.read', scope: PermissionScope.org },
      { key: 'attendance.self', scope: PermissionScope.own },
      { key: 'attendance.read', scope: PermissionScope.department },
      { key: 'task.create.self', scope: PermissionScope.own },
      { key: 'task.assign', scope: PermissionScope.org },
      { key: 'task.read', scope: PermissionScope.department },
      { key: 'task.board.department', scope: PermissionScope.department },
      { key: 'task.work', scope: PermissionScope.own },
      { key: 'task.comment', scope: PermissionScope.department },
      { key: 'task.review', scope: PermissionScope.department },
      { key: 'task.manage', scope: PermissionScope.department },
      { key: 'team.read', scope: PermissionScope.department },
      { key: 'team.manage', scope: PermissionScope.department },
      { key: 'dashboard.read', scope: PermissionScope.department },
      { key: 'feedback.submit', scope: PermissionScope.own },
      { key: 'feedback.read', scope: PermissionScope.department },
    ],
  },
  {
    name: 'employee',
    description: 'Standard Employee',
    isSystem: true,
    permissions: [
      { key: 'employee.read', scope: PermissionScope.own },
      { key: 'attendance.self', scope: PermissionScope.own },
      { key: 'task.create.self', scope: PermissionScope.own },
      { key: 'task.assign', scope: PermissionScope.org },
      { key: 'task.read', scope: PermissionScope.team },
      { key: 'task.board.team', scope: PermissionScope.team },
      { key: 'task.work', scope: PermissionScope.own },
      { key: 'task.comment', scope: PermissionScope.team },
      { key: 'team.read', scope: PermissionScope.team },
      { key: 'dashboard.read', scope: PermissionScope.own },
      { key: 'feedback.submit', scope: PermissionScope.own },
      { key: 'feedback.read', scope: PermissionScope.own },
    ],
  },
];
