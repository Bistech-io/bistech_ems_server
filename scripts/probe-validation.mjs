#!/usr/bin/env node
/**
 * Live HTTP Validation Prober for BisTech EMS Server.
 *
 * Modes:
 *   1. Safe Mode (default — safe against prod/dev/local, ZERO DB writes):
 *      - Probes public & authenticated endpoints with invalid sample inputs and asserts
 *        400 VALIDATION_ERROR + exact expected error.details[].field.
 *      - Probes authenticated GET query endpoints with valid sample filters and ensures no 400 error.
 *
 *   2. Write Round-Trip Mode (--allow-writes, restricted to local/dev unless --force-prod):
 *      - Also tests live POST/PATCH/DELETE payloads (Personal Details, Tasks, Feedback, Departments)
 *        with automatic restore/cleanup so no test data is left behind.
 *
 * Usage:
 *   npm run smoke:validation -- --target dev --username siam_ar --password "..."
 *   npm run smoke:validation -- --target dev --username siam_ar --password "..." --allow-writes
 */

import { pathToFileURL } from 'node:url';
import path from 'node:path';
import {
  TARGET_PRESETS,
  formatApiErrorDetail,
  loginAndCaptureSession,
  printResultsTable,
  runProbe,
} from './lib/smoke-http.mjs';
import * as defaultSamples from './validation-samples.mjs';

function parseArgs(argv) {
  const opts = {
    target: 'local',
    url: process.env.SMOKE_BASE_URL || '',
    username: process.env.SMOKE_USERNAME || '',
    password: process.env.SMOKE_PASSWORD || '',
    samplesFile: '',
    allowWrites: false,
    forceProd: false,
    strict200: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--allow-writes') opts.allowWrites = true;
    else if (arg === '--force-prod') opts.forceProd = true;
    else if (arg === '--strict-200') opts.strict200 = true;
    else if (arg === '--target' && argv[i + 1]) opts.target = argv[++i];
    else if (arg === '--url' && argv[i + 1]) opts.url = argv[++i];
    else if (arg === '--username' && argv[i + 1]) opts.username = argv[++i];
    else if (arg === '--password' && argv[i + 1]) opts.password = argv[++i];
    else if (arg === '--samples' && argv[i + 1]) opts.samplesFile = argv[++i];
  }
  return opts;
}

function validateErrorContract(probe) {
  return (json) => {
    if (json?.error?.code !== 'VALIDATION_ERROR') {
      return `Expected code VALIDATION_ERROR, got ${json?.error?.code || 'none'}`;
    }
    const details = json?.error?.details;
    if (!Array.isArray(details) || details.length === 0) {
      return 'Missing error.details[]';
    }
    if (probe.expectedField) {
      const hasField = details.some((d) => d?.field === probe.expectedField);
      if (!hasField) {
        const fields = details.map((d) => d?.field || '(root)').join(', ');
        return `Expected field "${probe.expectedField}", got [${fields}]`;
      }
    }
    return null;
  };
}

function skipRow(name, endpoint, expected, reason) {
  return {
    name,
    endpoint,
    expected,
    actual: 'SKIP',
    ms: 0,
    ok: true,
    skipped: true,
    detail: reason,
  };
}

function futureIsoDate(daysAhead = 7) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysAhead);
  return d.toISOString().slice(0, 10);
}

function toRestoreProfilePayload(data) {
  const normalizeDob = (val) => {
    if (!val) return null;
    if (typeof val === 'string' && val.length >= 10) return val.slice(0, 10);
    return null;
  };
  return {
    personalEmail: data?.personalEmail ?? null,
    personalPhone: data?.personalPhone ?? null,
    dateOfBirth: normalizeDob(data?.dateOfBirth),
    addressLine: data?.addressLine ?? null,
    city: data?.city ?? null,
    countryCode: data?.countryCode ?? null,
    emergencyContactName: data?.emergencyContactName ?? null,
    emergencyContactPhone: data?.emergencyContactPhone ?? null,
    emergencyContactRelation: data?.emergencyContactRelation ?? null,
  };
}

async function runWriteRoundTrips(baseUrl, samples, jar, csrfToken, strict200) {
  const results = [];
  const acceptStatus = strict200 ? 200 : [200, 403];
  const acceptCreateStatus = strict200 ? 201 : [201, 403];

  // 1. Personal Details round-trip with automatic state restoration
  const getProfile = await runProbe(
    baseUrl,
    {
      name: 'Snapshot personal profile',
      method: 'GET',
      path: '/api/v1/employees/me/profile',
      expectStatus: [200, 404],
      useCookies: true,
    },
    jar,
    csrfToken,
  );
  results.push(getProfile);

  if (getProfile.actual === '200' && getProfile.json?.data) {
    const restoreBody = toRestoreProfilePayload(getProfile.json.data);
    try {
      for (const sample of samples.PERSONAL_PROFILE_WRITE_SAMPLES || []) {
        results.push(
          await runProbe(
            baseUrl,
            {
              name: sample.name,
              method: 'PATCH',
              path: '/api/v1/employees/me/profile',
              body: sample.body,
              expectStatus: 200,
              useCookies: true,
              csrf: true,
              okDetail: () => 'Accepted & validated',
            },
            jar,
            csrfToken,
          ),
        );
      }
    } finally {
      results.push(
        await runProbe(
          baseUrl,
          {
            name: 'Restore personal profile',
            method: 'PATCH',
            path: '/api/v1/employees/me/profile',
            body: restoreBody,
            expectStatus: 200,
            useCookies: true,
            csrf: true,
            okDetail: () => 'Original fields restored',
          },
          jar,
          csrfToken,
        ),
      );
    }
  } else {
    results.push(
      skipRow(
        'Write personal details',
        'PATCH /api/v1/employees/me/profile',
        '200',
        'Account has no personal profile snapshot',
      ),
    );
  }

  // 2. Tasks + Sub-Tasks CRUD round-trip
  let createdTaskId = null;
  const createTaskRes = await runProbe(
    baseUrl,
    {
      name: 'Write task create (self)',
      method: 'POST',
      path: '/api/v1/tasks',
      body: {
        title: '[SMOKE_VALIDATION] Self task check',
        description: 'Automated live validation prober check',
        priority: 'medium',
        dueDate: futureIsoDate(7),
        assignmentType: 'self',
        requiresReview: false,
      },
      expectStatus: acceptCreateStatus,
      useCookies: true,
      csrf: true,
      okDetail: (_j, code) => (code === 403 ? 'RBAC 403 (not 400 validation)' : 'Created'),
    },
    jar,
    csrfToken,
  );
  results.push(createTaskRes);
  createdTaskId = createTaskRes.json?.data?.id || null;

  if (createdTaskId) {
    try {
      results.push(
        await runProbe(
          baseUrl,
          {
            name: 'Write task update',
            method: 'PATCH',
            path: `/api/v1/tasks/${createdTaskId}`,
            body: { title: '[SMOKE_VALIDATION] Updated task', priority: 'high' },
            expectStatus: acceptStatus,
            useCookies: true,
            csrf: true,
          },
          jar,
          csrfToken,
        ),
      );

      results.push(
        await runProbe(
          baseUrl,
          {
            name: 'Write sub-task create',
            method: 'POST',
            path: `/api/v1/tasks/${createdTaskId}/sub-tasks`,
            body: { title: '[SMOKE_VALIDATION] Sub-step', status: 'PENDING' },
            expectStatus: acceptCreateStatus,
            useCookies: true,
            csrf: true,
          },
          jar,
          csrfToken,
        ),
      );
    } finally {
      results.push(
        await runProbe(
          baseUrl,
          {
            name: 'Cleanup smoke task',
            method: 'DELETE',
            path: `/api/v1/tasks/${createdTaskId}`,
            expectStatus: [200, 403, 404],
            useCookies: true,
            csrf: true,
            okDetail: (_j, code) => (code === 200 ? 'Deleted disposable task' : `Status ${code}`),
          },
          jar,
          csrfToken,
        ),
      );
    }
  }

  // 3. Feedback + Comment CRUD round-trip
  let createdFeedbackId = null;
  const createFeedbackRes = await runProbe(
    baseUrl,
    {
      name: 'Write feedback create',
      method: 'POST',
      path: '/api/v1/feedback',
      body: {
        isNotice: false,
        kind: 'suggestion',
        category: 'system',
        subject: '[SMOKE_VALIDATION] Contract probe',
        body: 'Disposable smoke validation payload; auto-deleted immediately.',
      },
      expectStatus: acceptCreateStatus,
      useCookies: true,
      csrf: true,
      okDetail: (_j, code) => (code === 403 ? 'RBAC 403 (not 400 validation)' : 'Created'),
    },
    jar,
    csrfToken,
  );
  results.push(createFeedbackRes);
  createdFeedbackId = createFeedbackRes.json?.data?.id || null;

  if (createdFeedbackId) {
    try {
      results.push(
        await runProbe(
          baseUrl,
          {
            name: 'Write feedback comment',
            method: 'POST',
            path: `/api/v1/feedback/${createdFeedbackId}/comments`,
            body: { body: 'Smoke probe verification comment.' },
            expectStatus: acceptCreateStatus,
            useCookies: true,
            csrf: true,
          },
          jar,
          csrfToken,
        ),
      );
    } finally {
      results.push(
        await runProbe(
          baseUrl,
          {
            name: 'Cleanup smoke feedback',
            method: 'DELETE',
            path: `/api/v1/feedback/${createdFeedbackId}`,
            expectStatus: [200, 403, 404],
            useCookies: true,
            csrf: true,
            okDetail: (_j, code) => (code === 200 ? 'Deleted disposable feedback' : `Status ${code}`),
          },
          jar,
          csrfToken,
        ),
      );
    }
  }

  // 4. Departments CRUD round-trip (RBAC allows 403 unless --strict-200)
  let createdDeptId = null;
  const uniqueDeptName = `_SmokeProbe_${Date.now()}`;
  const createDeptRes = await runProbe(
    baseUrl,
    {
      name: 'Write department create',
      method: 'POST',
      path: '/api/v1/departments',
      body: { name: uniqueDeptName, description: 'Disposable probe department' },
      expectStatus: acceptCreateStatus,
      useCookies: true,
      csrf: true,
      okDetail: (_j, code) => (code === 403 ? 'RBAC 403 (not 400 validation)' : 'Created'),
    },
    jar,
    csrfToken,
  );
  results.push(createDeptRes);
  createdDeptId = createDeptRes.json?.data?.id || null;

  if (createdDeptId) {
    try {
      results.push(
        await runProbe(
          baseUrl,
          {
            name: 'Write department update',
            method: 'PATCH',
            path: `/api/v1/departments/${createdDeptId}`,
            body: { description: 'Updated disposable description' },
            expectStatus: acceptStatus,
            useCookies: true,
            csrf: true,
          },
          jar,
          csrfToken,
        ),
      );
    } finally {
      results.push(
        await runProbe(
          baseUrl,
          {
            name: 'Cleanup smoke department',
            method: 'DELETE',
            path: `/api/v1/departments/${createdDeptId}`,
            expectStatus: [200, 403, 404],
            useCookies: true,
            csrf: true,
            okDetail: (_j, code) => (code === 200 ? 'Deleted disposable dept' : `Status ${code}`),
          },
          jar,
          csrfToken,
        ),
      );
    }
  }

  return results;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      [
        'BisTech EMS Live HTTP Sample-Input Validation Prober',
        '',
        'Usage:',
        '  npm run smoke:validation -- [--target local|dev|prod] [--url <baseUrl>]',
        '                              [--username <u> --password <p>]',
        '                              [--allow-writes] [--strict-200] [--samples <path>]',
        '',
        'Notes:',
        '  - Without --allow-writes, ZERO DB writes occur (safe on prod).',
        '  - With --allow-writes (local/dev only), also verifies live POST/PATCH payloads & auto-cleans up.',
      ].join('\n'),
    );
    return;
  }

  const rawBase = opts.url || TARGET_PRESETS[opts.target] || TARGET_PRESETS.local;
  const baseUrl = rawBase.replace(/\/+$/, '');
  const isProdTarget =
    opts.target === 'prod' || baseUrl === TARGET_PRESETS.prod || opts.target === 'web-prod';

  if (opts.allowWrites && isProdTarget && !opts.forceProd) {
    console.error(
      'Refusing --allow-writes against production target. Use --target dev (or pass --force-prod to override).',
    );
    process.exit(2);
  }

  const samples = opts.samplesFile
    ? await import(pathToFileURL(path.resolve(opts.samplesFile)).href)
    : defaultSamples;

  console.log(`\nRunning BisTech EMS Live Validation Prober against: ${baseUrl}`);
  console.log(
    `Mode: ${opts.allowWrites ? 'SAFE + LIVE WRITE ROUND-TRIPS (auto-cleanup)' : 'READ-ONLY & CONTRACT GUARDS (zero DB writes)'}\n`,
  );

  const jar = new Map();
  let csrfToken = '';
  const results = [];

  // 1. Unauthenticated validation contract checks
  for (const probe of samples.PUBLIC_INVALID_PROBES || []) {
    results.push(
      await runProbe(
        baseUrl,
        {
          name: probe.name,
          method: probe.method,
          path: probe.path,
          body: probe.body,
          expectStatus: 400,
          validate: validateErrorContract(probe),
          okDetail: (json) => formatApiErrorDetail(json),
        },
        jar,
        csrfToken,
      ),
    );
  }

  // 2. Authenticated invalid DTO probes + valid GET query probes (+ optional write round-trips)
  if (opts.username && opts.password) {
    const session = await loginAndCaptureSession(baseUrl, opts.username, opts.password, jar);
    results.push(session.loginResult);
    csrfToken = session.csrfToken;

    if (session.loginResult.ok) {
      for (const probe of samples.PROTECTED_INVALID_PROBES || []) {
        results.push(
          await runProbe(
            baseUrl,
            {
              name: probe.name,
              method: probe.method,
              path: probe.path,
              body: probe.body,
              expectStatus: 400,
              useCookies: true,
              csrf: probe.method !== 'GET',
              validate: validateErrorContract(probe),
              okDetail: (json) => formatApiErrorDetail(json),
            },
            jar,
            csrfToken,
          ),
        );
      }

      const validQueryExpect = opts.strict200 ? 200 : [200, 403];
      for (const qProbe of samples.READ_QUERY_VALID_PROBES || []) {
        results.push(
          await runProbe(
            baseUrl,
            {
              name: qProbe.name,
              method: 'GET',
              path: qProbe.path,
              expectStatus: validQueryExpect,
              useCookies: true,
              okDetail: (_j, code) => (code === 403 ? 'RBAC 403 (query valid)' : '200 OK'),
            },
            jar,
            csrfToken,
          ),
        );
      }

      if (opts.allowWrites) {
        const writeResults = await runWriteRoundTrips(
          baseUrl,
          samples,
          jar,
          csrfToken,
          opts.strict200,
        );
        results.push(...writeResults);
      } else {
        results.push(
          skipRow(
            'Live write round-trips',
            'POST/PATCH/DELETE',
            '200/201',
            'Skipped (pass --allow-writes on local/dev)',
          ),
        );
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
      '(Tip: pass --username <user> --password <pass> to also probe all 26+ authenticated DTO & query contracts.)\n',
    );
  }

  printResultsTable(results);

  const failed = results.filter((r) => !r.ok);
  const skipped = results.filter((r) => r.skipped);
  console.log(
    `\nSummary: ${results.length - failed.length - skipped.length} passed, ${skipped.length} skipped, ${failed.length} failed.`,
  );
  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
