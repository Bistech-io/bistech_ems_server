#!/usr/bin/env node
/**
 * Live API smoke checker for BisTech EMS Server.
 * Usage:
 *   npm run smoke:api -- --target prod
 *   npm run smoke:api -- --target dev --username siam_ar --password "..."
 *   npm run smoke:api -- --url http://localhost:4000
 */

const TARGET_PRESETS = {
  local: 'http://localhost:4000',
  dev: 'https://bistech-ems-server-dev.vercel.app',
  prod: 'https://bistech-ems-server.vercel.app',
  'web-prod': 'https://bistech-ems.vercel.app',
};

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

function extractCookies(headers) {
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie();
  }
  const raw = headers.get('set-cookie');
  return raw ? [raw] : [];
}

function mergeCookies(jar, setCookieHeaders) {
  for (const header of setCookieHeaders) {
    const pair = header.split(';')[0]?.trim();
    const eqIdx = pair?.indexOf('=') ?? -1;
    if (eqIdx > 0) {
      jar.set(pair.slice(0, eqIdx), pair.slice(eqIdx + 1));
    }
  }
}

function formatCookieHeader(jar) {
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

async function runProbe(baseUrl, spec, jar, csrfToken) {
  const started = performance.now();
  const headers = { Accept: 'application/json' };
  if (spec.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (spec.useCookies && jar.size > 0) {
    headers.Cookie = formatCookieHeader(jar);
  }
  if (spec.csrf && csrfToken) {
    headers['X-CSRF-Token'] = csrfToken;
  }

  let res;
  let text = '';
  let json = null;
  let networkErr = null;
  try {
    res = await fetch(`${baseUrl}${spec.path}`, {
      method: spec.method,
      headers,
      body: spec.body !== undefined ? JSON.stringify(spec.body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    text = await res.text();
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
  } catch (err) {
    networkErr = err instanceof Error ? err.message : String(err);
  }

  const ms = Math.round(performance.now() - started);
  const actualStatus = res ? res.status : 'ERR';
  const expected = Array.isArray(spec.expectStatus) ? spec.expectStatus : [spec.expectStatus];

  let ok = !networkErr && expected.includes(actualStatus);
  let detail = networkErr || '';

  if (ok && spec.validate) {
    const checkMsg = spec.validate(json, res);
    if (checkMsg) {
      ok = false;
      detail = checkMsg;
    }
  }

  if (!ok && !detail && json?.error) {
    const errCode = json.error.code || 'ERROR';
    const errMsg = json.error.message || '';
    detail = `${errCode}: ${errMsg}`.slice(0, 70);
  }

  return {
    name: spec.name,
    endpoint: `${spec.method} ${spec.path}`,
    expected: expected.join('/'),
    actual: String(actualStatus),
    ms,
    ok,
    detail,
    res,
    json,
  };
}

function printTable(results) {
  const cols = {
    status: 6,
    name: Math.max(10, ...results.map((r) => r.name.length)),
    endpoint: Math.max(12, ...results.map((r) => r.endpoint.length)),
    exp: 8,
    got: 6,
    ms: 7,
  };

  const line = (s) => console.log(s);
  const pad = (v, len) => String(v).padEnd(len, ' ');
  const sep = `${'-'.repeat(cols.status)}  ${'-'.repeat(cols.name)}  ${'-'.repeat(cols.endpoint)}  ${'-'.repeat(cols.exp)}  ${'-'.repeat(cols.got)}  ${'-'.repeat(cols.ms)}  ------`;

  line(
    `${pad('STATE', cols.status)}  ${pad('CHECK', cols.name)}  ${pad('ENDPOINT', cols.endpoint)}  ${pad('EXPECTED', cols.exp)}  ${pad('ACTUAL', cols.got)}  ${pad('TIME', cols.ms)}  DETAIL`,
  );
  line(sep);

  for (const r of results) {
    const badge = r.ok ? 'PASS' : 'FAIL';
    line(
      `${pad(badge, cols.status)}  ${pad(r.name, cols.name)}  ${pad(r.endpoint, cols.endpoint)}  ${pad(r.expected, cols.exp)}  ${pad(r.actual, cols.got)}  ${pad(`${r.ms}ms`, cols.ms)}  ${r.detail || ''}`,
    );
  }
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
      body: { newPassword: 'weakpassone' },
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
    ['Employee dashboard (anon)', '/api/v1/dashboard/me'],
    ['HR dashboard (anon)', '/api/v1/dashboard/hr'],
    ['Company dashboard (anon)', '/api/v1/dashboard/company'],
    ['Summary dashboard (anon)', '/api/v1/dashboard/summary'],
    ['Organization (anon)', '/api/v1/organization'],
    ['Org settings (anon)', '/api/v1/organization/settings'],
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
    const loginResult = await runProbe(
      baseUrl,
      {
        name: 'Auth login',
        method: 'POST',
        path: '/api/v1/auth/login',
        body: { username: opts.username, password: opts.password },
        expectStatus: 200,
      },
      jar,
      csrfToken,
    );
    results.push(loginResult);

    if (loginResult.ok && loginResult.res) {
      mergeCookies(jar, extractCookies(loginResult.res.headers));
      csrfToken = loginResult.json?.data?.csrfToken || '';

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
        ['Dashboard /me (authed)', '/api/v1/dashboard/me', expectedAuthStatus],
        ['Dashboard /hr (authed)', '/api/v1/dashboard/hr', expectedAuthStatus],
        ['Dashboard /company (authed)', '/api/v1/dashboard/company', expectedAuthStatus],
        ['Dashboard /summary (authed)', '/api/v1/dashboard/summary', expectedAuthStatus],
        ['Organization (authed)', '/api/v1/organization', expectedAuthStatus],
        ['Org settings (authed)', '/api/v1/organization/settings', expectedAuthStatus],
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

  printTable(results);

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
