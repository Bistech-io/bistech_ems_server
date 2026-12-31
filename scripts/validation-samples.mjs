/**
 * Sample inputs for live HTTP validation probing (`npm run smoke:validation`).
 *
 * Add new probes here to test live NestJS DTO validation over HTTP without changing test runner code:
 * - PUBLIC_INVALID_PROBES:   Unauthenticated 400 VALIDATION_ERROR checks (0 DB writes).
 * - PROTECTED_INVALID_PROBES: Authenticated 400 VALIDATION_ERROR checks across all modules (0 DB writes).
 * - READ_QUERY_VALID_PROBES:  Authenticated GET query-param checks with realistic filters (0 DB writes).
 * - WRITE_ROUNDTRIP_SUITES:   Live POST/PATCH/DELETE round-trips with realistic UI payloads + automatic cleanup
 *                             (runs ONLY when `--allow-writes` is passed on local/dev).
 */

const SAMPLE_UUID = '11111111-1111-4111-8111-111111111111';

export const PUBLIC_INVALID_PROBES = [
  {
    name: 'Auth login missing fields',
    method: 'POST',
    path: '/api/v1/auth/login',
    body: {},
    expectedField: 'username',
  },
  {
    name: 'Auth forgot-password bad email',
    method: 'POST',
    path: '/api/v1/auth/forgot-password',
    body: { username: '__probe_user__', email: 'not-an-email' },
    expectedField: 'email',
  },
  {
    name: 'Auth verify-otp short code',
    method: 'POST',
    path: '/api/v1/auth/verify-otp',
    body: { email: 'probe@bistech.io', otp: '12AB' },
    expectedField: 'otp',
  },
  {
    name: 'Auth reset-password weak pwd',
    method: 'POST',
    path: '/api/v1/auth/reset-password',
    body: { newPassword: 'weak' },
    expectedField: 'newPassword',
  },
];

export const PROTECTED_INVALID_PROBES = [
  // Auth
  {
    name: 'Auth change-password short pwd',
    method: 'POST',
    path: '/api/v1/auth/change-password',
    body: { currentPassword: 'OldPassword@123', newPassword: 'short' },
    expectedField: 'newPassword',
  },

  // Attendance
  {
    name: 'Attendance check-in long note',
    method: 'POST',
    path: '/api/v1/attendance/check-in',
    body: { note: 'x'.repeat(201) },
    expectedField: 'note',
  },
  {
    name: 'Attendance check-out long note',
    method: 'POST',
    path: '/api/v1/attendance/check-out',
    body: { note: 'x'.repeat(201) },
    expectedField: 'note',
  },
  {
    name: 'Attendance /me inverted range',
    method: 'GET',
    path: '/api/v1/attendance/me?from=2026-12-20&to=2026-12-01',
    expectedField: 'from',
  },
  {
    name: 'Attendance list invalid status',
    method: 'GET',
    path: '/api/v1/attendance?status=half_day',
    expectedField: 'status',
  },
  {
    name: 'Attendance summary bad groupBy',
    method: 'GET',
    path: '/api/v1/attendance/summary?groupBy=year',
    expectedField: 'groupBy',
  },

  // Employees & Personal Details
  {
    name: 'Employee create bad firstName',
    method: 'POST',
    path: '/api/v1/employees',
    body: {
      firstName: 'Ashik01',
      lastName: 'Rahman',
      workEmail: 'ashik.probe@bistech.com',
      phone: '+8801989815238',
      departmentId: SAMPLE_UUID,
      designationId: SAMPLE_UUID,
      employmentType: 'full_time',
      joiningDate: '2026-12-01',
    },
    expectedField: 'firstName',
  },
  {
    name: 'Personal profile non-ISO DOB',
    method: 'PATCH',
    path: '/api/v1/employees/me/profile',
    body: { dateOfBirth: '19/10/1996' },
    expectedField: 'dateOfBirth',
  },
  {
    name: 'Personal profile phone dashes',
    method: 'PATCH',
    path: '/api/v1/employees/me/profile',
    body: { personalPhone: '+880 1989-815238' },
    expectedField: 'personalPhone',
  },
  {
    name: 'Personal profile strict unknown',
    method: 'PATCH',
    path: '/api/v1/employees/me/profile',
    body: { unexpectedUiField: 'oops' },
  },

  // Departments & Designations
  {
    name: 'Department create blank name',
    method: 'POST',
    path: '/api/v1/departments',
    body: { name: '   ' },
    expectedField: 'name',
  },
  {
    name: 'Designation create blank title',
    method: 'POST',
    path: '/api/v1/designations',
    body: { title: '' },
    expectedField: 'title',
  },
  {
    name: 'Assign dept head bad UUID',
    method: 'PUT',
    path: `/api/v1/departments/${SAMPLE_UUID}/head`,
    body: { employeeId: 'not-a-uuid' },
    expectedField: 'employeeId',
  },

  // Teams
  {
    name: 'Team create 1-char name',
    method: 'POST',
    path: '/api/v1/teams',
    body: { departmentId: SAMPLE_UUID, name: 'X' },
    expectedField: 'name',
  },
  {
    name: 'Teams list bad dept UUID',
    method: 'GET',
    path: '/api/v1/teams?departmentId=bad-uuid',
    expectedField: 'departmentId',
  },

  // Tasks & Feedback
  {
    name: 'Task create missing assignees',
    method: 'POST',
    path: '/api/v1/tasks',
    body: { title: 'Broken task', assignmentType: 'individual' },
    expectedField: 'assigneeIds',
  },
  {
    name: 'Task create past dueDate',
    method: 'POST',
    path: '/api/v1/tasks',
    body: { title: 'Past due task', assignmentType: 'self', dueDate: '2020-01-01' },
    expectedField: 'dueDate',
  },
  {
    name: 'Tasks list bad query status',
    method: 'GET',
    path: '/api/v1/tasks?status=paused',
    expectedField: 'status',
  },
  {
    name: 'Feedback create short subject',
    method: 'POST',
    path: '/api/v1/feedback',
    body: { subject: 'Bug', body: 'Valid body length over ten chars' },
    expectedField: 'subject',
  },
  {
    name: 'Feedback list invalid status',
    method: 'GET',
    path: '/api/v1/feedback?status=archived',
    expectedField: 'status',
  },

  // Users & Roles
  {
    name: 'Users list limit > 100',
    method: 'GET',
    path: '/api/v1/users?limit=250',
    expectedField: 'limit',
  },
  {
    name: 'Role create invalid slug',
    method: 'POST',
    path: '/api/v1/roles',
    body: { name: 'qa-lead', permissions: [{ key: 'tasks.read', scope: 'org' }] },
    expectedField: 'name',
  },

  // Organization Settings
  {
    name: 'Org settings 12h workStart',
    method: 'PATCH',
    path: '/api/v1/organization/settings',
    body: { workStart: '09:00 AM' },
    expectedField: 'workStart',
  },
  {
    name: 'Org settings bad timezone',
    method: 'PATCH',
    path: '/api/v1/organization/settings',
    body: { timezone: 'Mars/Olympus' },
    expectedField: 'timezone',
  },

  // Remote Workspace
  {
    name: 'Remote workspace BRB missing minutes',
    method: 'PATCH',
    path: '/api/v1/remote-workspace/status',
    body: { status: 'brb' },
    expectedField: 'brbMinutes',
  },
  {
    name: 'Remote workspace talk minutes > 15',
    method: 'PUT',
    path: '/api/v1/remote-workspace/talk',
    body: { text: 'Quick check', minutes: 20 },
    expectedField: 'minutes',
  },
  {
    name: 'Remote workspace note bad expiry',
    method: 'PUT',
    path: '/api/v1/remote-workspace/note',
    body: { text: 'Deploying soon', expiresIn: '2h' },
    expectedField: 'expiresIn',
  },
  {
    name: 'Remote workspace avatar gender/hair mismatch',
    method: 'PUT',
    path: '/api/v1/remote-workspace/avatar',
    body: {
      genderSet: 'male',
      hairStyle: 'female_long',
      hairColor: 'black',
      headCovering: 'none',
      dressStyle: 'shirt',
      dressColor: 'navy',
      deskItems: ['clock'],
    },
    expectedField: 'hairStyle',
  },
];

export const READ_QUERY_VALID_PROBES = [
  {
    name: 'Query attendance/me valid range',
    path: '/api/v1/attendance/me?from=2026-12-01&to=2026-12-03',
  },
  {
    name: 'Query attendance/summary month',
    path: '/api/v1/attendance/summary?groupBy=month',
  },
  {
    name: 'Query attendance present p1',
    path: '/api/v1/attendance?page=1&limit=10&status=present',
  },
  {
    name: 'Query tasks active sorted',
    path: '/api/v1/tasks?status=active&sort=dueDate&order=asc&page=1&limit=10',
  },
  {
    name: 'Query tasks/me priority=high',
    path: '/api/v1/tasks/me?priority=high&page=1&limit=10',
  },
  {
    name: 'Query tasks board/department',
    path: '/api/v1/tasks/board/department',
  },
  {
    name: 'Query tasks board/team',
    path: '/api/v1/tasks/board/team',
  },
  {
    name: 'Query task-submissions pending',
    path: '/api/v1/task-submissions?reviewStatus=pending',
  },
  {
    name: 'Query feedback valid filters',
    path: '/api/v1/feedback?isNotice=false&status=open&page=1&limit=10',
  },
  {
    name: 'Query teams valid pagination',
    path: '/api/v1/teams?page=1&limit=10',
  },
  {
    name: 'Query users valid pagination',
    path: '/api/v1/users?page=1&limit=10',
  },
  {
    name: 'Query notifications unread-count with workspaceVersion=0',
    path: '/api/v1/notifications/unread-count?workspaceVersion=0',
  },
];

export const PERSONAL_PROFILE_WRITE_SAMPLES = [
  {
    name: 'Write personal details (+880 + ISO DOB)',
    body: {
      personalPhone: '+8801989815238',
      dateOfBirth: '1996-10-19',
      city: 'Dhaka',
      addressLine: 'Badda',
      emergencyContactName: 'Smoke Validation Test',
      emergencyContactPhone: '+8801989815238',
    },
  },
];
