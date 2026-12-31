import type { z } from 'zod';
import { createFoodMenuSchema, updateFoodMenuSchema } from '../src/food-menus/dto/food-menu.dto.js';
import { assignFoodAnnouncerSchema } from '../src/users/dto/food-announcer.dto.js';
import { createGuestAccountSchema } from '../src/users/dto/guest-account.dto.js';
import {
  attendanceListQuerySchema,
  attendanceSummaryQuerySchema,
} from '../src/attendance/dto/attendance-list-query.dto.js';
import { attendanceMeQuerySchema } from '../src/attendance/dto/attendance-me-query.dto.js';
import { checkInSchema } from '../src/attendance/dto/check-in.dto.js';
import { checkOutSchema } from '../src/attendance/dto/check-out.dto.js';
import { changePasswordSchema } from '../src/auth/dto/change-password.dto.js';
import { loginSchema } from '../src/auth/dto/login.dto.js';
import {
  forgotPasswordSchema,
  resetPasswordSchema,
  strongPasswordSchema,
  verifyOtpSchema,
} from '../src/auth/dto/reset-password.dto.js';
import { assignDepartmentHeadSchema } from '../src/departments/dto/assign-department-head.dto.js';
import {
  createDepartmentSchema,
  updateDepartmentSchema,
} from '../src/departments/dto/department.dto.js';
import {
  createDesignationSchema,
  updateDesignationSchema,
} from '../src/departments/dto/designation.dto.js';
import { updateEmployeeAccountStatusSchema } from '../src/employees/dto/account-status.dto.js';
import { createEmployeeSchema } from '../src/employees/dto/create-employee.dto.js';
import { updateEmployeeProfileSchema } from '../src/employees/dto/update-employee-profile.dto.js';
import { updateEmployeeSchema } from '../src/employees/dto/update-employee.dto.js';
import {
  createFeedbackCommentSchema,
  createFeedbackSchema,
  listFeedbackCommentsQuerySchema,
  listFeedbackQuerySchema,
  updateFeedbackSchema,
} from '../src/feedback/dto/feedback.dto.js';
import { updateOrganizationSettingsSchema } from '../src/organization/dto/update-settings.dto.js';
import {
  createSubTaskSchema,
  updateSubTaskSchema,
} from '../src/tasks/dto/sub-task.dto.js';
import {
  departmentBoardQuerySchema,
  myTasksQuerySchema,
  teamBoardQuerySchema,
} from '../src/tasks/dto/task-board.dto.js';
import {
  createCommentSchema,
  createSubmissionSchema,
  listCommentsQuerySchema,
  listSubmissionsQuerySchema,
  requestTaskReviewSchema,
  reviewSubmissionSchema,
  updateAssignmentStatusSchema,
} from '../src/tasks/dto/task-workflow.dto.js';
import {
  assignTaskSchema,
  cancelTaskSchema,
  createTaskSchema,
  deleteOldTasksQuerySchema,
  listTasksQuerySchema,
  updateTaskSchema,
} from '../src/tasks/dto/task.dto.js';
import {
  addTeamMembersSchema,
  createTeamSchema,
  listTeamsQuerySchema,
  updateTeamSchema,
} from '../src/teams/dto/team.dto.js';
import { listUsersQuerySchema } from '../src/users/dto/list-users-query.dto.js';
import {
  listNotificationsQuerySchema,
  unreadCountQuerySchema,
  updateNotificationPreferencesSchema,
} from '../src/notifications/dto/notifications.dto.js';
import {
  putRemoteAvatarSchema,
  putRemoteNoteSchema,
  putRemoteTalkSchema,
  updateRemoteStatusSchema,
} from '../src/remote-workspace/dto/remote-workspace.dto.js';
import {
  createRoleSchema,
  updateRoleSchema,
} from '../src/users/dto/role.dto.js';
import { updateUserRolesSchema } from '../src/users/dto/update-user-roles.dto.js';

export interface ValidSampleCase {
  /** Human-readable description shown in Vitest output */
  label: string;
  /** Shallow-merged onto baseValid (omit keys with value undefined to remove them) */
  patch?: Record<string, unknown>;
  /** Full replacement payload instead of merging onto baseValid */
  payload?: unknown;
  /** Optional partial assertion on the parsed/transformed output */
  expectedParsed?: Record<string, unknown>;
}

export interface InvalidSampleCase {
  /** Human-readable description shown in Vitest output */
  label: string;
  /** Shallow-merged onto baseValid (keys set to undefined are deleted before parsing) */
  patch?: Record<string, unknown>;
  /** Full replacement payload instead of merging onto baseValid */
  payload?: unknown;
  /** Expected failing field path (e.g. 'personalPhone', 'personalProfile.dateOfBirth') */
  expectedField?: string;
  /** Optional substring expected in at least one Zod issue message */
  expectedMessageIncludes?: string;
}

export interface DtoSampleSuite {
  /** Group & DTO name displayed in Vitest output */
  name: string;
  schema: z.ZodType;
  baseValid: unknown;
  shouldPass?: ValidSampleCase[];
  shouldFail?: InvalidSampleCase[];
}

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';

function isoDaysFromToday(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const FUTURE_DUE_ISO = isoDaysFromToday(7);
const FAR_FUTURE_DUE_ISO = isoDaysFromToday(800);

/**
 * Data-Driven Sample Inputs for EVERY DTO Validation Schema.
 *
 * How to add a new sample test:
 * 1. Find the DTO entry below (or add a new DtoSampleSuite).
 * 2. Add a 1-line object to `shouldPass` (for real user inputs that MUST succeed)
 *    or `shouldFail` (for invalid inputs that MUST fail on `expectedField`).
 * 3. Run `npm run test:dto` (or `npm test`) to verify all fields at a glance.
 */
export const DTO_SAMPLE_MATRIX: DtoSampleSuite[] = [
  // ---------------------------------------------------------------------------
  // AUTH MODULE
  // ---------------------------------------------------------------------------
  {
    name: 'Auth / loginSchema',
    schema: loginSchema,
    baseValid: {
      username: 'siam.admin',
      password: 'Password@123',
    },
    shouldPass: [
      {
        label: 'trims and lowercases username',
        patch: { username: '  Siam.Admin  ' },
        expectedParsed: { username: 'siam.admin' },
      },
      {
        label: 'accepts optional organizationSlug',
        patch: { organizationSlug: 'bistech' },
      },
    ],
    shouldFail: [
      {
        label: 'rejects empty username',
        patch: { username: '   ' },
        expectedField: 'username',
      },
      {
        label: 'rejects empty password',
        patch: { password: '' },
        expectedField: 'password',
      },
      {
        label: 'rejects unknown field via strict()',
        patch: { rememberMe: true },
      },
    ],
  },
  {
    name: 'Auth / changePasswordSchema',
    schema: changePasswordSchema,
    baseValid: {
      currentPassword: 'OldPassword@123',
      newPassword: 'NewStrongPass@123',
    },
    shouldPass: [
      { label: 'accepts minimum 8-char new password', patch: { newPassword: 'Pass@123' } },
    ],
    shouldFail: [
      {
        label: 'rejects missing currentPassword',
        patch: { currentPassword: '' },
        expectedField: 'currentPassword',
      },
      {
        label: 'rejects newPassword shorter than 8 chars',
        patch: { newPassword: 'Short@1' },
        expectedField: 'newPassword',
      },
    ],
  },
  {
    name: 'Auth / forgotPasswordSchema',
    schema: forgotPasswordSchema,
    baseValid: {
      username: 'ashik',
      email: 'ashik@bistech.com',
    },
    shouldPass: [
      {
        label: 'lowercases optional organizationSlug',
        patch: { organizationSlug: 'BisTech' },
        expectedParsed: { organizationSlug: 'bistech' },
      },
    ],
    shouldFail: [
      { label: 'rejects blank username', patch: { username: ' ' }, expectedField: 'username' },
      { label: 'rejects invalid email', patch: { email: 'not-an-email' }, expectedField: 'email' },
    ],
  },
  {
    name: 'Auth / verifyOtpSchema',
    schema: verifyOtpSchema,
    baseValid: {
      email: 'ashik@bistech.com',
      otp: '123456',
    },
    shouldPass: [
      { label: 'accepts optional username with trimmed OTP', patch: { username: 'ashik', otp: ' 654321 ' } },
    ],
    shouldFail: [
      { label: 'rejects 5-digit OTP', patch: { otp: '12345' }, expectedField: 'otp' },
      { label: 'rejects non-numeric OTP', patch: { otp: '12AB56' }, expectedField: 'otp' },
    ],
  },
  {
    name: 'Auth / strongPasswordSchema',
    schema: strongPasswordSchema,
    baseValid: 'simplepass',
    shouldPass: [
      { label: 'accepts any 8+ lowercase characters', payload: 'abcdefgh' },
      { label: 'accepts symbols + mixed case + digit (8 chars)', payload: 'Abcdef1!' },
      { label: 'accepts passphrase with spaces', payload: 'my office pass' },
    ],
    shouldFail: [
      { label: 'rejects < 8 chars', payload: 'short12' },
      { label: 'rejects > 128 chars', payload: 'a'.repeat(129) },
    ],
  },
  {
    name: 'Auth / resetPasswordSchema',
    schema: resetPasswordSchema,
    baseValid: {
      token: 'reset-token-abc123',
      newPassword: 'simplepass',
    },
    shouldPass: [
      {
        label: 'accepts resetToken alias',
        patch: { token: undefined, resetToken: 'alt-token-xyz' },
      },
      {
        label: 'accepts first-login flow without token when authenticated',
        patch: { token: undefined, currentPassword: 'TempPass@123' },
      },
    ],
    shouldFail: [
      {
        label: 'rejects newPassword shorter than 8 chars',
        patch: { newPassword: 'short12' },
        expectedField: 'newPassword',
      },
      {
        label: 'rejects empty token string',
        patch: { token: '   ' },
        expectedField: 'token',
      },
    ],
  },

  // ---------------------------------------------------------------------------
  // ATTENDANCE MODULE
  // ---------------------------------------------------------------------------
  {
    name: 'Attendance / checkInSchema',
    schema: checkInSchema,
    baseValid: { note: 'Working from Dhaka office' },
    shouldPass: [{ label: 'accepts empty body {}', payload: {} }],
    shouldFail: [
      {
        label: 'rejects note > 200 chars',
        patch: { note: 'a'.repeat(201) },
        expectedField: 'note',
      },
    ],
  },
  {
    name: 'Attendance / checkOutSchema',
    schema: checkOutSchema,
    baseValid: { note: 'Wrapped up sprint tasks' },
    shouldPass: [{ label: 'accepts empty body {}', payload: {} }],
    shouldFail: [
      {
        label: 'rejects note > 200 chars',
        patch: { note: 'a'.repeat(201) },
        expectedField: 'note',
      },
    ],
  },
  {
    name: 'Attendance / attendanceMeQuerySchema',
    schema: attendanceMeQuerySchema,
    baseValid: { from: '2026-12-01', to: '2026-12-31' },
    shouldPass: [
      { label: 'accepts empty query {}', payload: {} },
      { label: 'accepts same from and to date', patch: { from: '2026-12-03', to: '2026-12-03' } },
    ],
    shouldFail: [
      {
        label: 'rejects non-ISO from date',
        patch: { from: '01/12/2026' },
        expectedField: 'from',
      },
      {
        label: 'rejects from after to',
        patch: { from: '2026-12-15', to: '2026-12-01' },
        expectedField: 'from',
      },
    ],
  },
  {
    name: 'Attendance / attendanceListQuerySchema',
    schema: attendanceListQuerySchema,
    baseValid: { page: '1', limit: '20', status: 'present' },
    shouldPass: [
      { label: 'coerces query numbers and accepts filters', patch: { employeeId: UUID_1, departmentId: UUID_2 } },
    ],
    shouldFail: [
      { label: 'rejects limit > 100', patch: { limit: '150' }, expectedField: 'limit' },
      { label: 'rejects invalid status enum', patch: { status: 'half_day' }, expectedField: 'status' },
      { label: 'rejects invalid employeeId UUID', patch: { employeeId: 'bad-id' }, expectedField: 'employeeId' },
    ],
  },
  {
    name: 'Attendance / attendanceSummaryQuerySchema',
    schema: attendanceSummaryQuerySchema,
    baseValid: { groupBy: 'day', from: '2026-11-01', to: '2026-11-30' },
    shouldPass: [{ label: 'accepts month grouping with defaults', payload: { groupBy: 'month' } }],
    shouldFail: [
      { label: 'rejects unsupported groupBy', patch: { groupBy: 'year' }, expectedField: 'groupBy' },
      { label: 'rejects from > to range', patch: { from: '2026-12-10', to: '2026-12-01' }, expectedField: 'from' },
    ],
  },

  // ---------------------------------------------------------------------------
  // EMPLOYEES MODULE
  // ---------------------------------------------------------------------------
  {
    name: 'Employees / createEmployeeSchema',
    schema: createEmployeeSchema,
    baseValid: {
      firstName: 'Ashikur',
      lastName: 'Rahman',
      workEmail: 'ashik.work@bistech.com',
      phone: '+8801989815238',
      departmentId: UUID_1,
      designationId: UUID_2,
      employmentType: 'full_time',
      joiningDate: '2026-12-01',
    },
    shouldPass: [
      { label: 'accepts 01x work phone', patch: { phone: '01711000099' } },
      { label: 'treats blank optional phone as undefined', patch: { phone: '  ' } },
      {
        label: 'accepts nested personalProfile with +880 phones and ISO DOB',
        patch: {
          personalProfile: {
            dateOfBirth: '1996-10-19',
            personalEmail: 'ashikurrahman88722@gmail.com',
            personalPhone: '+8801989815238',
            addressLine: 'House #12, Road-5, Badda',
            city: 'Dhaka',
            countryCode: 'BD',
            emergencyContactName: 'Ashikur Rahman',
            emergencyContactPhone: '+8801989815238',
            emergencyContactRelation: 'Brother',
          },
        },
      },
      {
        label: 'accepts blank personalProfile strings as optional',
        patch: {
          personalProfile: {
            dateOfBirth: '',
            personalPhone: '',
            emergencyContactPhone: '',
          },
        },
      },
    ],
    shouldFail: [
      { label: 'rejects digits in firstName', patch: { firstName: 'Ashik123' }, expectedField: 'firstName' },
      { label: 'rejects symbols in lastName', patch: { lastName: 'Rahman@' }, expectedField: 'lastName' },
      { label: 'rejects invalid workEmail', patch: { workEmail: 'bad-email' }, expectedField: 'workEmail' },
      { label: 'rejects dashes in phone', patch: { phone: '+880-1989-815238' }, expectedField: 'phone' },
      { label: 'rejects DD/MM/YYYY joiningDate', patch: { joiningDate: '01/12/2026' }, expectedField: 'joiningDate' },
      {
        label: 'rejects non-ISO personalProfile.dateOfBirth',
        patch: { personalProfile: { dateOfBirth: '19/10/1996' } },
        expectedField: 'personalProfile.dateOfBirth',
      },
    ],
  },
  {
    name: 'Employees / updateEmployeeSchema',
    schema: updateEmployeeSchema,
    baseValid: {
      firstName: 'Ashikur',
      lastName: 'Rahman',
      phone: '+8801989815238',
      employmentStatus: 'active',
    },
    shouldPass: [
      { label: 'accepts empty partial patch {}', payload: {} },
      {
        label: 'coerces blank phone to null',
        patch: { phone: '' },
        expectedParsed: { phone: null },
      },
      { label: 'accepts designationTitle inline update', patch: { designationTitle: 'Senior Engineer' } },
    ],
    shouldFail: [
      { label: 'rejects invalid employmentStatus', patch: { employmentStatus: 'terminated' }, expectedField: 'employmentStatus' },
      { label: 'rejects non-numeric phone', patch: { phone: 'phone-123' }, expectedField: 'phone' },
      { label: 'rejects bad joiningDate format', patch: { joiningDate: '2026/12/01' }, expectedField: 'joiningDate' },
    ],
  },
  {
    name: 'Employees / updateEmployeeProfileSchema (Personal Details form)',
    schema: updateEmployeeProfileSchema,
    baseValid: {
      personalEmail: 'ashikurrahman88722@gmail.com',
      personalPhone: '+8801989815238',
      dateOfBirth: '1996-10-19',
      city: 'Dhaka',
      addressLine: 'Badda',
      emergencyContactName: 'Ashikur Rahman',
      emergencyContactPhone: '+8801989815238',
    },
    shouldPass: [
      { label: 'accepts single-field patch (city only)', payload: { city: 'Dhaka' } },
      { label: 'accepts +880 numbers on personal & emergency phones', payload: { personalPhone: '+8801989815238', emergencyContactPhone: '+8801989815238' } },
      {
        label: 'coerces blank strings to null for optional fields',
        payload: { personalEmail: '', personalPhone: '', dateOfBirth: '', addressLine: '', city: '' },
        expectedParsed: { personalEmail: null, personalPhone: null, dateOfBirth: null, addressLine: null, city: null },
      },
      {
        label: 'uppercases 2-letter countryCode',
        payload: { countryCode: 'bd' },
        expectedParsed: { countryCode: 'BD' },
      },
    ],
    shouldFail: [
      {
        label: 'rejects DD/MM/YYYY dateOfBirth',
        patch: { dateOfBirth: '19/10/1996' },
        expectedField: 'dateOfBirth',
      },
      {
        label: 'rejects phone with spaces/dashes',
        patch: { personalPhone: '+880 1989-815238' },
        expectedField: 'personalPhone',
      },
      {
        label: 'rejects invalid personalEmail',
        patch: { personalEmail: 'ashik@invalid' },
        expectedField: 'personalEmail',
      },
      {
        label: 'rejects invalid emergencyContactPhone',
        patch: { emergencyContactPhone: 'N/A' },
        expectedField: 'emergencyContactPhone',
      },
      {
        label: 'rejects 3-letter countryCode',
        patch: { countryCode: 'BGD' },
        expectedField: 'countryCode',
      },
    ],
  },
  {
    name: 'Employees / updateEmployeeAccountStatusSchema',
    schema: updateEmployeeAccountStatusSchema,
    baseValid: { frozen: true, reason: 'Temporary leave' },
    shouldPass: [{ label: 'accepts unfreeze without reason', payload: { frozen: false } }],
    shouldFail: [
      { label: 'rejects non-boolean frozen', patch: { frozen: 'true' }, expectedField: 'frozen' },
      { label: 'rejects reason > 300 chars', patch: { reason: 'x'.repeat(301) }, expectedField: 'reason' },
    ],
  },

  // ---------------------------------------------------------------------------
  // DEPARTMENTS & DESIGNATIONS MODULE
  // ---------------------------------------------------------------------------
  {
    name: 'Departments / createDepartmentSchema',
    schema: createDepartmentSchema,
    baseValid: { name: 'Engineering', description: 'Core product engineering' },
    shouldPass: [{ label: 'accepts null description', patch: { description: null } }],
    shouldFail: [
      { label: 'rejects blank department name', patch: { name: '   ' }, expectedField: 'name' },
      { label: 'rejects description > 500 chars', patch: { description: 'a'.repeat(501) }, expectedField: 'description' },
    ],
  },
  {
    name: 'Departments / updateDepartmentSchema',
    schema: updateDepartmentSchema,
    baseValid: { name: 'Platform Engineering' },
    shouldPass: [{ label: 'accepts empty partial patch', payload: {} }],
    shouldFail: [{ label: 'rejects empty name string', patch: { name: '' }, expectedField: 'name' }],
  },
  {
    name: 'Departments / createDesignationSchema',
    schema: createDesignationSchema,
    baseValid: { title: 'Software Engineer' },
    shouldFail: [
      { label: 'rejects blank title', patch: { title: '  ' }, expectedField: 'title' },
      { label: 'rejects title > 100 chars', patch: { title: 'x'.repeat(101) }, expectedField: 'title' },
    ],
  },
  {
    name: 'Departments / updateDesignationSchema',
    schema: updateDesignationSchema,
    baseValid: { title: 'Senior Software Engineer' },
    shouldFail: [{ label: 'rejects blank title', patch: { title: '' }, expectedField: 'title' }],
  },
  {
    name: 'Departments / assignDepartmentHeadSchema',
    schema: assignDepartmentHeadSchema,
    baseValid: { employeeId: UUID_1 },
    shouldPass: [{ label: 'accepts null to unassign head', payload: { employeeId: null } }],
    shouldFail: [{ label: 'rejects invalid employeeId UUID', payload: { employeeId: 'not-a-uuid' }, expectedField: 'employeeId' }],
  },

  // ---------------------------------------------------------------------------
  // TEAMS MODULE
  // ---------------------------------------------------------------------------
  {
    name: 'Teams / createTeamSchema',
    schema: createTeamSchema,
    baseValid: {
      departmentId: UUID_1,
      name: 'Backend Squad',
      description: 'API and DB services',
      memberIds: [UUID_2],
    },
    shouldPass: [
      {
        label: 'defaults memberIds to empty array',
        patch: { memberIds: undefined },
        expectedParsed: { memberIds: [] },
      },
    ],
    shouldFail: [
      { label: 'rejects 1-char team name', patch: { name: 'A' }, expectedField: 'name' },
      { label: 'rejects bad departmentId', patch: { departmentId: '123' }, expectedField: 'departmentId' },
      { label: 'rejects invalid member UUID', patch: { memberIds: ['bad-id'] }, expectedField: 'memberIds.0' },
    ],
  },
  {
    name: 'Teams / updateTeamSchema',
    schema: updateTeamSchema,
    baseValid: { name: 'Core API Squad', description: null },
    shouldPass: [{ label: 'accepts empty partial payload {}', payload: {} }],
    shouldFail: [{ label: 'rejects short team name', patch: { name: 'X' }, expectedField: 'name' }],
  },
  {
    name: 'Teams / addTeamMembersSchema',
    schema: addTeamMembersSchema,
    baseValid: { employeeIds: [UUID_1, UUID_2] },
    shouldFail: [
      { label: 'rejects empty employeeIds array', patch: { employeeIds: [] }, expectedField: 'employeeIds' },
      { label: 'rejects non-UUID employeeId', patch: { employeeIds: ['invalid'] }, expectedField: 'employeeIds.0' },
    ],
  },
  {
    name: 'Teams / listTeamsQuerySchema',
    schema: listTeamsQuerySchema,
    baseValid: { departmentId: UUID_1, page: '2', limit: '25' },
    shouldPass: [{ label: 'applies default page and limit', payload: {} }],
    shouldFail: [{ label: 'rejects limit < 1', patch: { limit: 0 }, expectedField: 'limit' }],
  },

  // ---------------------------------------------------------------------------
  // TASKS, SUB-TASKS & WORKFLOW MODULE
  // ---------------------------------------------------------------------------
  {
    name: 'Tasks / createTaskSchema',
    schema: createTaskSchema,
    baseValid: {
      title: 'Deploy API smoke suite',
      description: 'Verify dev and prod routes',
      priority: 'high',
      dueDate: FUTURE_DUE_ISO,
      assignmentType: 'individual',
      assigneeIds: [UUID_1],
      requiresReview: true,
    },
    shouldPass: [
      {
        label: 'accepts self task without assigneeId or teamId',
        payload: { title: 'Personal checklist', assignmentType: 'self' },
      },
      {
        label: 'accepts team task with teamId',
        payload: { title: 'Sprint review', assignmentType: 'team', teamId: UUID_2 },
      },
      {
        label: 'accepts nested initial subTasks',
        patch: {
          subTasks: [{ title: 'Write matrix' }, { title: 'Run Vitest', status: 'IN_PROGRESS' }],
        },
      },
    ],
    shouldFail: [
      {
        label: 'rejects individual task without any assignee',
        patch: { assigneeIds: undefined },
        expectedField: 'assigneeIds',
      },
      {
        label: 'rejects self task with assigneeId',
        payload: { title: 'Bad self', assignmentType: 'self', assigneeId: UUID_1 },
        expectedField: 'assigneeId',
      },
      {
        label: 'rejects team task missing teamId',
        payload: { title: 'Bad team', assignmentType: 'team' },
        expectedField: 'teamId',
      },
      {
        label: 'rejects past dueDate',
        patch: { dueDate: '2020-01-01' },
        expectedField: 'dueDate',
      },
      {
        label: 'rejects dueDate > 2 years ahead',
        patch: { dueDate: FAR_FUTURE_DUE_ISO },
        expectedField: 'dueDate',
      },
    ],
  },
  {
    name: 'Tasks / updateTaskSchema',
    schema: updateTaskSchema,
    baseValid: { title: 'Updated task title', priority: 'urgent', dueDate: null },
    shouldFail: [
      { label: 'rejects blank title', patch: { title: '   ' }, expectedField: 'title' },
      { label: 'rejects non-ISO dueDate', patch: { dueDate: '12-31-2026' }, expectedField: 'dueDate' },
    ],
  },
  {
    name: 'Tasks / listTasksQuerySchema',
    schema: listTasksQuerySchema,
    baseValid: { status: 'active', priority: 'medium', sort: 'dueDate', order: 'asc' },
    shouldPass: [{ label: 'accepts empty query with defaults', payload: {} }],
    shouldFail: [
      { label: 'rejects dueFrom after dueTo', patch: { dueFrom: '2026-12-20', dueTo: '2026-12-10' }, expectedField: 'dueFrom' },
      { label: 'rejects createdFrom after createdTo', patch: { createdFrom: '2026-12-20', createdTo: '2026-12-10' }, expectedField: 'createdFrom' },
    ],
  },
  {
    name: 'Tasks / deleteOldTasksQuerySchema',
    schema: deleteOldTasksQuerySchema,
    baseValid: { olderThan: '1m' },
    shouldPass: [{ label: 'accepts explicit createdFrom/createdTo range', payload: { createdFrom: '2026-01-01', createdTo: '2026-02-01' } }],
    shouldFail: [
      { label: 'rejects unsupported olderThan enum', patch: { olderThan: '6m' }, expectedField: 'olderThan' },
      { label: 'rejects inverted createdFrom/createdTo', payload: { createdFrom: '2026-05-01', createdTo: '2026-04-01' }, expectedField: 'createdFrom' },
    ],
  },
  {
    name: 'Tasks / cancelTaskSchema',
    schema: cancelTaskSchema,
    baseValid: { reason: 'Duplicate requirement' },
    shouldFail: [{ label: 'rejects blank cancel reason', patch: { reason: ' ' }, expectedField: 'reason' }],
  },
  {
    name: 'Tasks / assignTaskSchema',
    schema: assignTaskSchema,
    baseValid: { assigneeId: UUID_3 },
    shouldFail: [{ label: 'rejects non-UUID assigneeId', patch: { assigneeId: 'emp-1' }, expectedField: 'assigneeId' }],
  },
  {
    name: 'Tasks / createSubTaskSchema',
    schema: createSubTaskSchema,
    baseValid: { title: 'Add unit tests', description: 'Cover edge inputs' },
    shouldPass: [
      {
        label: 'defaults status to PENDING',
        expectedParsed: { status: 'PENDING' },
      },
    ],
    shouldFail: [
      { label: 'rejects empty sub-task title', patch: { title: '' }, expectedField: 'title' },
      { label: 'rejects invalid status enum', patch: { status: 'DONE' }, expectedField: 'status' },
    ],
  },
  {
    name: 'Tasks / updateSubTaskSchema',
    schema: updateSubTaskSchema,
    baseValid: { status: 'COMPLETED' },
    shouldPass: [{ label: 'accepts title-only update', payload: { title: 'Renamed step' } }],
    shouldFail: [
      {
        label: 'rejects empty object {} when no fields provided',
        payload: {},
        expectedMessageIncludes: 'At least one of title, description, or status',
      },
    ],
  },
  {
    name: 'Tasks / Board Queries (myTasksQuerySchema, departmentBoardQuerySchema, teamBoardQuerySchema)',
    schema: myTasksQuerySchema,
    baseValid: { status: 'in_progress', priority: 'high' },
    shouldPass: [{ label: 'accepts defaults for empty query', payload: {} }],
    shouldFail: [{ label: 'rejects unknown status', patch: { status: 'blocked' }, expectedField: 'status' }],
  },
  {
    name: 'Tasks / departmentBoardQuerySchema',
    schema: departmentBoardQuerySchema,
    baseValid: { departmentId: UUID_1 },
    shouldPass: [{ label: 'accepts empty query {}', payload: {} }],
    shouldFail: [{ label: 'rejects bad departmentId UUID', patch: { departmentId: 'eng' }, expectedField: 'departmentId' }],
  },
  {
    name: 'Tasks / teamBoardQuerySchema',
    schema: teamBoardQuerySchema,
    baseValid: { teamId: UUID_2 },
    shouldPass: [{ label: 'accepts empty query {}', payload: {} }],
    shouldFail: [{ label: 'rejects bad teamId UUID', patch: { teamId: 'team-1' }, expectedField: 'teamId' }],
  },
  {
    name: 'Tasks / updateAssignmentStatusSchema',
    schema: updateAssignmentStatusSchema,
    baseValid: { status: 'in_review', note: 'Ready for lead check' },
    shouldFail: [{ label: 'rejects invalid status', patch: { status: 'paused' }, expectedField: 'status' }],
  },
  {
    name: 'Tasks / createSubmissionSchema',
    schema: createSubmissionSchema,
    baseValid: {
      note: 'Completed PR and attached deployment preview.',
      links: ['https://github.com/Bistech-io/bistech_ems/pull/1'],
    },
    shouldPass: [{ label: 'accepts submission without links', payload: { note: 'Uploaded report' } }],
    shouldFail: [
      { label: 'rejects empty submission note', patch: { note: '   ' }, expectedField: 'note' },
      { label: 'rejects non-https URL (http://)', patch: { links: ['http://example.com'] }, expectedField: 'links.0' },
      {
        label: 'rejects more than 5 links',
        patch: {
          links: [
            'https://a.test',
            'https://b.test',
            'https://c.test',
            'https://d.test',
            'https://e.test',
            'https://f.test',
          ],
        },
        expectedField: 'links',
      },
    ],
  },
  {
    name: 'Tasks / listSubmissionsQuerySchema',
    schema: listSubmissionsQuerySchema,
    baseValid: { reviewStatus: 'pending', taskId: UUID_1 },
    shouldPass: [{ label: 'accepts empty query {}', payload: {} }],
    shouldFail: [{ label: 'rejects invalid reviewStatus', patch: { reviewStatus: 'rejected' }, expectedField: 'reviewStatus' }],
  },
  {
    name: 'Tasks / reviewSubmissionSchema',
    schema: reviewSubmissionSchema,
    baseValid: { decision: 'approved', note: 'Looks solid' },
    shouldPass: [
      { label: 'accepts approved without note', payload: { decision: 'approved' } },
      {
        label: 'accepts changes_requested when note is provided',
        payload: { decision: 'changes_requested', note: 'Please handle null dates' },
      },
    ],
    shouldFail: [
      {
        label: 'requires note when decision is changes_requested',
        payload: { decision: 'changes_requested' },
        expectedField: 'note',
      },
    ],
  },
  {
    name: 'Tasks / listCommentsQuerySchema & createCommentSchema',
    schema: createCommentSchema,
    baseValid: { kind: 'comment', body: 'Verified on dev branch.' },
    shouldPass: [
      { label: 'defaults kind to comment', payload: { body: 'Follow-up note' }, expectedParsed: { kind: 'comment' } },
    ],
    shouldFail: [{ label: 'rejects empty comment body', patch: { body: '  ' }, expectedField: 'body' }],
  },
  {
    name: 'Tasks / listCommentsQuerySchema',
    schema: listCommentsQuerySchema,
    baseValid: { cursor: UUID_1, limit: '20' },
    shouldPass: [{ label: 'accepts empty query {}', payload: {} }],
    shouldFail: [{ label: 'rejects non-UUID cursor', patch: { cursor: '123' }, expectedField: 'cursor' }],
  },
  {
    name: 'Tasks / requestTaskReviewSchema',
    schema: requestTaskReviewSchema,
    baseValid: { targetRole: 'dept_head', note: 'Please review ASAP' },
    shouldFail: [
      { label: 'rejects unsupported targetRole', patch: { targetRole: 'hr_manager' }, expectedField: 'targetRole' },
      { label: 'rejects invalid targetEmployeeId UUID', patch: { targetEmployeeId: 'bad' }, expectedField: 'targetEmployeeId' },
    ],
  },

  // ---------------------------------------------------------------------------
  // FEEDBACK & BOARD MODULE
  // ---------------------------------------------------------------------------
  {
    name: 'Feedback / createFeedbackSchema',
    schema: createFeedbackSchema,
    baseValid: {
      isNotice: false,
      kind: 'suggestion',
      category: 'tasks',
      subject: 'Improve filter persistence on Tasks',
      body: 'Keep selected status and assignee filters after page refresh.',
    },
    shouldPass: [
      { label: 'accepts notice payload', patch: { isNotice: true } },
    ],
    shouldFail: [
      { label: 'rejects subject < 5 chars', patch: { subject: 'Help' }, expectedField: 'subject' },
      { label: 'rejects body < 10 chars', patch: { body: 'Too short' }, expectedField: 'body' },
      { label: 'rejects food, which has its own menu', patch: { isNotice: true, category: 'food', pinExpiresAt: '2099-01-01T18:00:00.000Z' }, expectedField: 'category' },
      { label: 'rejects unknown category', patch: { category: 'payroll' }, expectedField: 'category' },
    ],
  },
  {
    name: 'Feedback / listFeedbackQuerySchema',
    schema: listFeedbackQuerySchema,
    baseValid: { isNotice: 'true', status: 'open', page: '1', limit: '20' },
    shouldPass: [
      { label: 'coerces string "false" to boolean false', patch: { isNotice: 'false' }, expectedParsed: { isNotice: false } },
    ],
    shouldFail: [{ label: 'rejects invalid status', patch: { status: 'archived' }, expectedField: 'status' }],
  },
  {
    name: 'Feedback / updateFeedbackSchema',
    schema: updateFeedbackSchema,
    baseValid: { status: 'resolved', resolutionNote: 'Shipped in v1.4' },
    shouldFail: [
      { label: 'rejects empty object {} without status or resolutionNote', payload: {} },
    ],
  },
  {
    name: 'Feedback / createFeedbackCommentSchema',
    schema: createFeedbackCommentSchema,
    baseValid: { body: 'Confirmed on staging.' },
    shouldFail: [{ label: 'rejects blank body', patch: { body: '   ' }, expectedField: 'body' }],
  },
  {
    name: 'Feedback / listFeedbackCommentsQuerySchema',
    schema: listFeedbackCommentsQuerySchema,
    baseValid: { page: '1', limit: '10' },
    shouldFail: [{ label: 'rejects page < 1', patch: { page: 0 }, expectedField: 'page' }],
  },

  // ---------------------------------------------------------------------------
  // USERS & ACCESS CONTROL ROLES MODULE
  // ---------------------------------------------------------------------------
  {
    name: 'Users / listUsersQuerySchema',
    schema: listUsersQuerySchema,
    baseValid: { role: 'HR_Manager', search: 'ashik', page: '1', limit: '20' },
    shouldPass: [
      {
        label: 'lowercases role filter',
        patch: { role: '  Dept_Head ' },
        expectedParsed: { role: 'dept_head' },
      },
    ],
    shouldFail: [{ label: 'rejects limit > 100', patch: { limit: 200 }, expectedField: 'limit' }],
  },
  {
    name: 'Users / createRoleSchema',
    schema: createRoleSchema,
    baseValid: {
      name: 'qa_lead',
      displayName: 'QA Lead',
      description: 'Leads automated verification',
      permissions: [{ key: 'tasks.read', scope: 'department' }],
    },
    shouldPass: [
      {
        label: 'normalizes role slug and defaults permission scope to org',
        patch: { name: '  Project_Coord  ', permissions: [{ key: 'employees.read' }] },
        expectedParsed: { name: 'project_coord', permissions: [{ key: 'employees.read', scope: 'org' }] },
      },
    ],
    shouldFail: [
      { label: 'rejects hyphens/spaces in role slug', patch: { name: 'qa-lead' }, expectedField: 'name' },
      { label: 'rejects empty permissions array', patch: { permissions: [] }, expectedField: 'permissions' },
      { label: 'rejects unsupported permission scope', patch: { permissions: [{ key: 'tasks.read', scope: 'global' }] }, expectedField: 'permissions.0.scope' },
    ],
  },
  {
    name: 'Users / updateRoleSchema',
    schema: updateRoleSchema,
    baseValid: {
      description: 'Updated role scope',
      permissions: [{ key: 'tasks.manage', scope: 'org' }],
    },
    shouldFail: [
      { label: 'rejects empty object {} when neither description nor permissions is set', payload: {} },
      { label: 'rejects empty permissions array', patch: { permissions: [] }, expectedField: 'permissions' },
    ],
  },
  {
    name: 'Users / createGuestAccountSchema',
    schema: createGuestAccountSchema,
    baseValid: {
      displayName: 'Client Demo',
      username: 'client.demo',
      email: 'client@example.com',
      password: 'long-enough-1',
    },
    shouldPass: [
      {
        label: 'normalizes username and email',
        patch: { username: ' Client.Demo ', email: ' Client@Example.com ' },
        expectedParsed: { username: 'client.demo', email: 'client@example.com' },
      },
    ],
    shouldFail: [
      { label: 'rejects a short password', patch: { password: 'short' }, expectedField: 'password' },
      { label: 'rejects spaces in username', patch: { username: 'client demo' }, expectedField: 'username' },
      { label: 'rejects an invalid email', patch: { email: 'client' }, expectedField: 'email' },
      { label: 'rejects attempts to set roles', patch: { roles: ['super_admin'] } },
    ],
  },
  {
    name: 'Food menus / createFoodMenuSchema',
    schema: createFoodMenuSchema,
    baseValid: {
      servingDate: '2099-01-01',
      items: [{ dish: 'plain-rice' }, { dish: 'goru-vuna', isMain: true }],
    },
    shouldPass: [
      { label: 'accepts a typed name for an "other" dish', patch: { items: [{ dish: 'vorta-other', customName: 'শুঁটকি ভর্তা' }] } },
      { label: 'accepts two differently named "other" dishes', patch: { items: [{ dish: 'vorta-other', customName: 'শুঁটকি ভর্তা' }, { dish: 'vorta-other', customName: 'টমেটো ভর্তা' }, { dish: 'salad-other', customName: 'মিক্সড সালাদ' }] } },
    ],
    shouldFail: [
      { label: 'rejects an impossible date', patch: { servingDate: '2099-02-30' }, expectedField: 'servingDate' },
      { label: 'rejects a date with a time', patch: { servingDate: '2099-01-01T00:00:00Z' }, expectedField: 'servingDate' },
      { label: 'rejects an empty menu', patch: { items: [] }, expectedField: 'items' },
      { label: 'rejects an unknown dish', patch: { items: [{ dish: 'pizza' }] }, expectedField: 'items.0.dish' },
      { label: 'rejects the same dish twice', patch: { items: [{ dish: 'dal' }, { dish: 'dal' }] }, expectedField: 'items.1.dish' },
      { label: 'rejects two main dishes', patch: { items: [{ dish: 'goru-vuna', isMain: true }, { dish: 'dim-vuna', isMain: true }] }, expectedField: 'items.1.isMain' },
      { label: 'rejects an "other" dish without a name', patch: { items: [{ dish: 'vaji-other', customName: ' ' }] }, expectedField: 'items.0.customName' },
      { label: 'rejects a typed name on a known dish', patch: { items: [{ dish: 'dal', customName: 'ডাল' }] }, expectedField: 'items.0.customName' },
      { label: 'rejects more than 12 dishes', patch: { items: Array.from({ length: 13 }, (_, i) => ({ dish: 'vaji-other', customName: `ভাজি ${i}` })) }, expectedField: 'items' },
    ],
  },
  {
    name: 'Food menus / updateFoodMenuSchema',
    schema: updateFoodMenuSchema,
    baseValid: { items: [{ dish: 'dal' }] },
    shouldFail: [
      { label: 'rejects moving a menu to another date', patch: { servingDate: '2099-01-01' } },
    ],
  },
  {
    name: 'Users / assignFoodAnnouncerSchema',
    schema: assignFoodAnnouncerSchema,
    baseValid: { userId: UUID_1 },
    shouldFail: [
      { label: 'rejects an invalid userId', patch: { userId: 'nadia' }, expectedField: 'userId' },
    ],
  },
  {
    name: 'Users / updateUserRolesSchema',
    schema: updateUserRolesSchema,
    baseValid: { roles: ['dept_head', 'employee'], departmentId: UUID_1 },
    shouldFail: [
      { label: 'rejects empty roles array', patch: { roles: [] }, expectedField: 'roles' },
      { label: 'rejects invalid departmentId UUID', patch: { departmentId: 'hr' }, expectedField: 'departmentId' },
    ],
  },

  // ---------------------------------------------------------------------------
  // ORGANIZATION SETTINGS MODULE
  // ---------------------------------------------------------------------------
  {
    name: 'Organization / updateOrganizationSettingsSchema',
    schema: updateOrganizationSettingsSchema,
    baseValid: {
      workStart: '09:00',
      graceMinutes: 15,
      workEnd: '18:00',
      timezone: 'Asia/Dhaka',
      weekendDays: [5, 6],
      allowedOfficeIps: ['203.0.113.10', '192.168.1.0/24'],
    },
    shouldPass: [
      { label: 'accepts empty partial update {}', payload: {} },
      {
        label: 'deduplicates allowedOfficeIps entries',
        patch: { allowedOfficeIps: ['203.0.113.10', '203.0.113.10'] },
        expectedParsed: { allowedOfficeIps: ['203.0.113.10'] },
      },
    ],
    shouldFail: [
      { label: 'rejects 12-hour workStart string', patch: { workStart: '09:00 AM' }, expectedField: 'workStart' },
      { label: 'rejects negative graceMinutes', patch: { graceMinutes: -5 }, expectedField: 'graceMinutes' },
      { label: 'rejects invalid timezone', patch: { timezone: 'Mars/Olympus' }, expectedField: 'timezone' },
      { label: 'rejects duplicate weekendDays', patch: { weekendDays: [5, 5] }, expectedField: 'weekendDays' },
      { label: 'rejects invalid office IP/CIDR', patch: { allowedOfficeIps: ['999.999.1.1'] }, expectedField: 'allowedOfficeIps.0' },
    ],
  },

  // ---------------------------------------------------------------------------
  // NOTIFICATIONS MODULE
  // ---------------------------------------------------------------------------
  {
    name: 'Notifications / listNotificationsQuerySchema',
    schema: listNotificationsQuerySchema,
    baseValid: { page: 1, limit: 20, unreadOnly: 'true', type: 'task.assigned' },
    shouldPass: [
      { label: 'accepts empty query with defaults', payload: {} },
      {
        label: 'coerces string pagination and unreadOnly',
        payload: { page: '2', limit: '15', unreadOnly: 'false' },
        expectedParsed: { page: 2, limit: 15, unreadOnly: false },
      },
    ],
    shouldFail: [
      { label: 'rejects limit > 50', patch: { limit: 51 }, expectedField: 'limit' },
      { label: 'rejects page < 1', patch: { page: 0 }, expectedField: 'page' },
      { label: 'rejects invalid unreadOnly string', patch: { unreadOnly: 'yes' }, expectedField: 'unreadOnly' },
    ],
  },
  {
    name: 'Notifications / updateNotificationPreferencesSchema',
    schema: updateNotificationPreferencesSchema,
    baseValid: {
      mutedCategories: ['subtasks', 'board'],
      emailEnabled: true,
      digestMode: 'daily',
    },
    shouldPass: [
      { label: 'accepts empty partial update {}', payload: {} },
      {
        label: 'deduplicates mutedCategories',
        patch: { mutedCategories: ['tasks', 'tasks'] },
        expectedParsed: { mutedCategories: ['tasks'] },
      },
    ],
    shouldFail: [
      {
        label: 'rejects unmuteable security category',
        patch: { mutedCategories: ['security'] },
        expectedField: 'mutedCategories.0',
      },
      {
        label: 'rejects unknown digestMode',
        patch: { digestMode: 'hourly' },
        expectedField: 'digestMode',
      },
    ],
  },
  {
    name: 'Notifications / unreadCountQuerySchema',
    schema: unreadCountQuerySchema,
    baseValid: { workspaceVersion: 5 },
    shouldPass: [
      { label: 'accepts empty query {}', payload: {} },
      { label: 'treats empty string workspaceVersion as undefined', payload: { workspaceVersion: '' }, expectedParsed: { workspaceVersion: undefined } },
      { label: 'coerces string workspaceVersion', payload: { workspaceVersion: '12' }, expectedParsed: { workspaceVersion: 12 } },
    ],
    shouldFail: [
      { label: 'rejects negative workspaceVersion', patch: { workspaceVersion: -1 }, expectedField: 'workspaceVersion' },
      { label: 'rejects non-integer workspaceVersion', patch: { workspaceVersion: 1.5 }, expectedField: 'workspaceVersion' },
    ],
  },

  // ---------------------------------------------------------------------------
  // REMOTE WORKSPACE MODULE
  // ---------------------------------------------------------------------------
  {
    name: 'RemoteWorkspace / updateRemoteStatusSchema',
    schema: updateRemoteStatusSchema,
    baseValid: { status: 'active' },
    shouldPass: [
      { label: 'accepts brb with brbMinutes 15', payload: { status: 'brb', brbMinutes: 15 } },
      { label: 'accepts dnd without brbMinutes', payload: { status: 'dnd' } },
    ],
    shouldFail: [
      { label: 'rejects brb without brbMinutes', payload: { status: 'brb' }, expectedField: 'brbMinutes' },
      { label: 'rejects brbMinutes > 60', payload: { status: 'brb', brbMinutes: 61 }, expectedField: 'brbMinutes' },
      { label: 'rejects brbMinutes on non-brb status', payload: { status: 'lunch', brbMinutes: 10 }, expectedField: 'brbMinutes' },
      { label: 'rejects custom status', payload: { status: 'coffee' }, expectedField: 'status' },
    ],
  },
  {
    name: 'RemoteWorkspace / putRemoteTalkSchema',
    schema: putRemoteTalkSchema,
    baseValid: { text: 'Anyone free to review PR #142?', minutes: 5 },
    shouldPass: [
      {
        label: 'strips newlines from text',
        payload: { text: 'Line 1\nLine 2', minutes: 15 },
        expectedParsed: { text: 'Line 1 Line 2', minutes: 15 },
      },
    ],
    shouldFail: [
      { label: 'rejects empty text', patch: { text: '   ' }, expectedField: 'text' },
      { label: 'rejects text > 80 chars', patch: { text: 'a'.repeat(81) }, expectedField: 'text' },
      { label: 'rejects minutes > 15', patch: { minutes: 16 }, expectedField: 'minutes' },
      { label: 'rejects minutes < 1', patch: { minutes: 0 }, expectedField: 'minutes' },
    ],
  },
  {
    name: 'RemoteWorkspace / putRemoteNoteSchema',
    schema: putRemoteNoteSchema,
    baseValid: { text: 'Deploying to staging', expiresIn: 'shift_end' },
    shouldPass: [
      {
        label: 'strips newlines and accepts never',
        payload: { text: 'Quick\nnote', expiresIn: 'never' },
        expectedParsed: { text: 'Quick note', expiresIn: 'never' },
      },
    ],
    shouldFail: [
      { label: 'rejects text > 100 chars', patch: { text: 'n'.repeat(101) }, expectedField: 'text' },
      { label: 'rejects invalid expiresIn', patch: { expiresIn: '2h' }, expectedField: 'expiresIn' },
    ],
  },
  {
    name: 'RemoteWorkspace / putRemoteAvatarSchema',
    schema: putRemoteAvatarSchema,
    baseValid: {
      genderSet: 'male',
      hairStyle: 'medium',
      hairColor: 'black',
      headCovering: 'tupi',
      dressStyle: 'panjabi',
      dressColor: 'white',
      deskItems: ['clock'],
    },
    shouldPass: [
      {
        label: 'accepts valid female set options with multiple props',
        payload: {
          genderSet: 'female',
          hairStyle: 'female_bun',
          hairColor: 'dark_brown',
          headCovering: 'hijab',
          dressStyle: 'abaya',
          dressColor: 'maroon',
          deskItems: ['coffee_mug', 'calendar', 'notebook_stack', 'plant'],
        },
      },
      {
        label: 'deduplicates repeated deskItems',
        patch: { deskItems: ['clock', 'clock'] },
        expectedParsed: { deskItems: ['clock'] },
      },
    ],
    shouldFail: [
      { label: 'rejects female hair for male set', patch: { hairStyle: 'female_long' }, expectedField: 'hairStyle' },
      { label: 'rejects hijab for male set', patch: { headCovering: 'hijab' }, expectedField: 'headCovering' },
      { label: 'rejects abaya for male set', patch: { dressStyle: 'abaya' }, expectedField: 'dressStyle' },
      {
        label: 'rejects more than 4 deskItems',
        patch: { deskItems: ['plant', 'clock', 'calendar', 'coffee_mug', 'toy_car'] },
        expectedField: 'deskItems',
      },
    ],
  },
];
