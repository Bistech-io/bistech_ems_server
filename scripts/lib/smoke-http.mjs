export const TARGET_PRESETS = {
  local: 'http://localhost:4000',
  dev: 'https://bistech-ems-server-dev.vercel.app',
  prod: 'https://bistech-ems-server.vercel.app',
  'web-prod': 'https://bistech-ems.vercel.app',
};

export function extractCookies(headers) {
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie();
  }
  const raw = headers.get('set-cookie');
  return raw ? [raw] : [];
}

export function mergeCookies(jar, setCookieHeaders) {
  for (const header of setCookieHeaders) {
    const pair = header.split(';')[0]?.trim();
    const eqIdx = pair?.indexOf('=') ?? -1;
    if (eqIdx > 0) {
      jar.set(pair.slice(0, eqIdx), pair.slice(eqIdx + 1));
    }
  }
}

export function formatCookieHeader(jar) {
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

export function formatApiErrorDetail(json) {
  if (!json?.error) return '';
  const errCode = json.error.code || 'ERROR';
  const errMsg = json.error.message || '';
  const details = Array.isArray(json.error.details)
    ? json.error.details
        .map((d) => (d?.field ? `${d.field}: ${d.message}` : d?.message || ''))
        .filter(Boolean)
        .join(', ')
    : '';
  const summary = details ? `${errCode} (${details})` : `${errCode}: ${errMsg}`;
  return summary.slice(0, 90);
}

export async function runProbe(baseUrl, spec, jar, csrfToken) {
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
    const checkMsg = spec.validate(json, res, actualStatus);
    if (checkMsg) {
      ok = false;
      detail = checkMsg;
    }
  }

  if (!ok && !detail && json?.error) {
    detail = formatApiErrorDetail(json);
  }

  return {
    name: spec.name,
    endpoint: `${spec.method} ${spec.path}`,
    expected: expected.join('/'),
    actual: String(actualStatus),
    ms,
    ok,
    detail: detail || (spec.okDetail ? spec.okDetail(json, actualStatus) : ''),
    res,
    json,
  };
}

export async function loginAndCaptureSession(baseUrl, username, password, jar) {
  const loginResult = await runProbe(
    baseUrl,
    {
      name: 'Auth login',
      method: 'POST',
      path: '/api/v1/auth/login',
      body: { username, password },
      expectStatus: 200,
    },
    jar,
    '',
  );

  let csrfToken = '';
  if (loginResult.ok && loginResult.res) {
    mergeCookies(jar, extractCookies(loginResult.res.headers));
    csrfToken = loginResult.json?.data?.csrfToken || '';
  }

  return { loginResult, csrfToken };
}

export function printResultsTable(results) {
  const cols = {
    status: 6,
    name: Math.max(10, ...results.map((r) => r.name.length)),
    endpoint: Math.max(12, ...results.map((r) => r.endpoint.length)),
    exp: Math.max(8, ...results.map((r) => r.expected.length)),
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
    const badge = r.skipped ? 'SKIP' : r.ok ? 'PASS' : 'FAIL';
    line(
      `${pad(badge, cols.status)}  ${pad(r.name, cols.name)}  ${pad(r.endpoint, cols.endpoint)}  ${pad(r.expected, cols.exp)}  ${pad(r.actual, cols.got)}  ${pad(`${r.ms}ms`, cols.ms)}  ${r.detail || ''}`,
    );
  }
}
