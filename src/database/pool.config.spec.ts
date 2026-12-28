import { describe, expect, it } from 'vitest';
import { buildPoolConfig } from './pool.config.js';

describe('buildPoolConfig', () => {
  it('keeps idle connections longer on a persistent server than on Vercel', () => {
    expect(buildPoolConfig('postgres://x', {}).idleTimeoutMillis).toBe(240_000);
    expect(buildPoolConfig('postgres://x', { VERCEL: '1' }).idleTimeoutMillis).toBe(60_000);
  });

  it('reads overrides and ignores invalid values', () => {
    expect(
      buildPoolConfig('postgres://x', { DB_POOL_MAX: '20', DB_POOL_IDLE_MS: '5000' }),
    ).toMatchObject({ max: 20, idleTimeoutMillis: 5000 });
    expect(buildPoolConfig('postgres://x', { DB_POOL_MAX: 'abc' }).max).toBe(10);
  });
});
