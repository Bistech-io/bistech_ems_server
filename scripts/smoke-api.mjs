#!/usr/bin/env node
/**
 * Live API smoke checker for BisTech EMS Server.
 * Usage:
 *   npm run smoke:api -- --target prod
 *   npm run smoke:api -- --target dev --username siam_ar --password "..."
 *   npm run smoke:api -- --url http://localhost:4000
 */

import {
  TARGET_PRESETS,
  extractCookies,
  loginAndCaptureSession,
  mergeCookies,
  printResultsTable,
  runProbe,
} from './lib/smoke-http.mjs';

function parseArgs(argv) {
  const opts = {
    target: 'local',
    url: process.env.SMOKE_BASE_URL || '',
    username: process.env.SMOKE_USERNAME || '',
    password: process.env.SMOKE_PASSWORD || '',
    strict200: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--strict-200') opts.strict200 = true;
    else if (arg === '--target' && argv[i + 1]) opts.target = argv[++i];
    else if (arg === '--url' && argv[i + 1]) opts.url = argv[++i];
    else if (arg === '--username' && argv[i + 1]) opts.username = argv[++i];
    else if (arg === '--password' && argv[i + 1]) opts.password = argv[++i];
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      [
        'BisTech EMS Live API Smoke Check',
        'Usage: npm run smoke:api -- [--target local|dev|prod|web-prod] [--url <baseUrl>] [--username <u> --password <p>] [--strict-200]',
      ].join('\n'),
    );
    return;
  }

  const rawBase = opts.url || TARGET_PRESETS[opts.target] || TARGET_PRESETS.local;
  const baseUrl = rawBase.replace(/\/+$/, '');
  console.log(`\nRunning BisTech EMS API smoke suite against: ${baseUrl}\n`);

  const jar = new Map();
  let csrfToken = '';
  const results = [];

  // 1. Public & Health checks
  const publicChecks = [
    ...(opts.target === 'web-prod'
      ? []
      : [
          {
            name: 'Service banner',
            method: 'GET',
            path: '/',
            expectStatus: 200,
          },
        ]),
    {
      name: 'Database health',
      method: 'GET',
      path: '/api/v1/health/db',
      expectStatus: 200,
      validate: (json) => (json?.status === 'connected' ? null : 'DB not connected'),
    },
    {
      name: 'Login schema validation',
      method: 'POST',
      path: '/api/v1/auth/login',
      body: {},
      expectStatus: 400,
      validate: (json) =>
        json?.error?.code === 'VALIDATION_ERROR' ? null : `Unexpected code ${json?.error?.code}`,
    },
    {
      name: 'Forgot-password user check',
      method: 'POST',
      path: '/api/v1/auth/forgot-password',
      body: { username: '__smoke_nonexistent__', email: 'smoke@bistech.io' },
      expectStatus: 400,
      validate: (json) =>
        json?.error?.code === 'VALIDATION_ERROR' ? null : `Unexpected code ${json?.error?.code}`,
    },
    {
      name: 'Verify-OTP invalid check',
      method: 'POST',
      path: '/api/v1/auth/verify-otp',
      body: { email: 'nobody@bistech.io', otp: '123456' },
      expectStatus: 422,
      validate: (json) =>
        json?.error?.code === 'OTP_INVALID' ? null : `Unexpected code ${json?.error?.code}`,
    },
    {
      name: 'Reset-pwd weak guard',
      method: 'POST',
      path: '/api/v1/auth/reset-password',
      body: { newPassword: 'short' },
      expectStatus: 400,
      validate: (json) =>
        json?.error?.code === 'VALIDATION_ERROR' && Array.isArray(json?.error?.details)
          ? null
          : 'Missing field validation details',
    },
    {
      name: 'Reset-pwd auth guard',
      method: 'POST',
      path: '/api/v1/auth/reset-password',
      body: { newPassword: 'StrongPassword#2026' },
      expectStatus: 401,
      validate: (json) =>
        json?.error?.code === 'UNAUTHORIZED' ? null : `Unexpected code ${json?.error?.code}`,
    },
    {
      name: 'Refresh without cookie',
      method: 'POST',
      path: '/api/v1/auth/refresh',
      expectStatus: 401,
    },
  ];

  // 2. Protected routes must enforce 401 when unauthenticated
  const protectedPaths = [
    ['Auth /me (anon)', '/api/v1/auth/me'],
    ['Users list (anon)', '/api/v1/users'],
    ['Roles list (anon)', '/api/v1/roles'],
    ['Permissions list (anon)', '/api/v1/permissions'],
    ['Departments list (anon)', '/api/v1/departments'],
    ['Designations list (anon)', '/api/v1/designations'],
    ['Employees list (anon)', '/api/v1/employees'],
    ['My profile (anon)', '/api/v1/employees/me/profile'],
    ['My attendance (anon)', '/api/v1/attendance/me'],
    ['Attendance summary (anon)', '/api/v1/attendance/summary'],
    ['Attendance logs (anon)', '/api/v1/attendance'],
    ['Teams list (anon)', '/api/v1/teams'],
    ['Tasks list (anon)', '/api/v1/tasks'],
    ['My tasks (anon)', '/api/v1/tasks/me'],
    ['Department board (anon)', '/api/v1/tasks/board/department'],
    ['Team board (anon)', '/api/v1/tasks/board/team'],
    ['Task assignees (anon)', '/api/v1/tasks/assignees'],
    ['Task submissions (anon)', '/api/v1/task-submissions'],
    ['Feedback list (anon)', '/api/v1/feedback'],
    ['Food menus (anon)', '/api/v1/food-menus'],
    ['Notifications list (anon)', '/api/v1/notifications'],
    ['Notifications unread (anon)', '/api/v1/notifications/unread-count'],
    ['Notifications prefs (anon)', '/api/v1/notifications/preferences'],
    ['Notifications cron (anon)', '/api/v1/notifications/cron/dispatch'],
    ['Employee dashboard (anon)', '/api/v1/dashboard/me'],
    ['HR dashboard (anon)', '/api/v1/dashboard/hr'],
    ['Company dashboard (anon)', '/api/v1/dashboard/company'],
    ['Summary dashboard (anon)', '/api/v1/dashboard/summary'],
    ['Organization (anon)', '/api/v1/organization'],
    ['Org settings (anon)', '/api/v1/organization/settings'],
    ['Remote workspace board (anon)', '/api/v1/remote-workspace/board'],
    ['Remote workspace avatar (anon)', '/api/v1/remote-workspace/avatar'],
  ];

  for (const spec of publicChecks) {
    results.push(await runProbe(baseUrl, spec, jar, csrfToken));
  }
  for (const [name, p] of protectedPaths) {
    results.push(
      await runProbe(baseUrl, { name, method: 'GET', path: p, expectStatus: 401 }, jar, csrfToken),
    );
  }

  // 3. Optional authenticated read & session-lifecycle sweep
  if (opts.username && opts.password) {
    const session = await loginAndCaptureSession(baseUrl, opts.username, opts.password, jar);
    results.push(session.loginResult);
    csrfToken = session.csrfToken;

    if (session.loginResult.ok) {
      const expectedAuthStatus = opts.strict200 ? 200 : [200, 403];
      const authRoutes = [
        ['Auth /me (authed)', '/api/v1/auth/me', 200],
        ['Users list (authed)', '/api/v1/users', expectedAuthStatus],
        ['Roles list (authed)', '/api/v1/roles', expectedAuthStatus],
        ['Permissions list (authed)', '/api/v1/permissions', expectedAuthStatus],
        ['Departments (authed)', '/api/v1/departments', expectedAuthStatus],
        ['Designations (authed)', '/api/v1/designations', expectedAuthStatus],
        ['Employees (authed)', '/api/v1/employees', expectedAuthStatus],
        ['My profile (authed)', '/api/v1/employees/me/profile', [200, 404]],
        ['My attendance (authed)', '/api/v1/attendance/me', expectedAuthStatus],
        ['Attendance summary (authed)', '/api/v1/attendance/summary', expectedAuthStatus],
        ['Attendance logs (authed)', '/api/v1/attendance', expectedAuthStatus],
        ['Teams (authed)', '/api/v1/teams', expectedAuthStatus],
        ['Tasks (authed)', '/api/v1/tasks', expectedAuthStatus],
        ['My tasks (authed)', '/api/v1/tasks/me', expectedAuthStatus],
        ['Dept board (authed)', '/api/v1/tasks/board/department', expectedAuthStatus],
        ['Team board (authed)', '/api/v1/tasks/board/team', expectedAuthStatus],
        ['Task assignees (authed)', '/api/v1/tasks/assignees', expectedAuthStatus],
        ['Task submissions (authed)', '/api/v1/task-submissions', expectedAuthStatus],
        ['Feedback (authed)', '/api/v1/feedback', expectedAuthStatus],
        ['Food menus (authed)', '/api/v1/food-menus', expectedAuthStatus],
        ['Dashboard /me (authed)', '/api/v1/dashboard/me', expectedAuthStatus],
        ['Dashboard /hr (authed)', '/api/v1/dashboard/hr', expectedAuthStatus],
        ['Dashboard /company (authed)', '/api/v1/dashboard/company', expectedAuthStatus],
        ['Dashboard /summary (authed)', '/api/v1/dashboard/summary', expectedAuthStatus],
        ['Organization (authed)', '/api/v1/organization', expectedAuthStatus],
        ['Org settings (authed)', '/api/v1/organization/settings', expectedAuthStatus],
        ['Remote workspace board (authed)', '/api/v1/remote-workspace/board', 200],
        ['Remote workspace avatar (authed)', '/api/v1/remote-workspace/avatar', [200, 404]],
      ];

      for (const [name, p, exp] of authRoutes) {
        results.push(
          await runProbe(
            baseUrl,
            { name, method: 'GET', path: p, expectStatus: exp, useCookies: true },
            jar,
            csrfToken,
          ),
        );
      }

      const refreshResult = await runProbe(
        baseUrl,
        {
          name: 'Auth refresh',
          method: 'POST',
          path: '/api/v1/auth/refresh',
          expectStatus: 200,
          useCookies: true,
          csrf: true,
        },
        jar,
        csrfToken,
      );
      results.push(refreshResult);
      if (refreshResult.ok && refreshResult.res) {
        mergeCookies(jar, extractCookies(refreshResult.res.headers));
        csrfToken = refreshResult.json?.data?.csrfToken || csrfToken;
      }

      results.push(
        await runProbe(
          baseUrl,
          {
            name: 'Auth logout',
            method: 'POST',
            path: '/api/v1/auth/logout',
            expectStatus: 200,
            useCookies: true,
            csrf: true,
          },
          jar,
          csrfToken,
        ),
      );
    }
  } else {
    console.log(
      '(Tip: pass --username <user> --password <pass> or set SMOKE_USERNAME / SMOKE_PASSWORD to also verify authenticated endpoints.)\n',
    );
  }

  printResultsTable(results);

  const failed = results.filter((r) => !r.ok);
  console.log(`\nSummary: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed.`);
  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
