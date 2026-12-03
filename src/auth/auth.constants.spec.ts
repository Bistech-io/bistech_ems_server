import { describe, expect, it, vi } from 'vitest';
import { AUTH_CONSTANTS, resolveJwtSecret } from './auth.constants.js';

describe('AUTH_CONSTANTS lockout policy', () => {
  it('enforces max 5 failed login attempts and a 15-minute lockout window', () => {
    expect(AUTH_CONSTANTS.MAX_FAILED_LOGIN_ATTEMPTS).toBe(5);
    expect(AUTH_CONSTANTS.LOCKOUT_DURATION_MS).toBe(15 * 60 * 1000);
  });
});

describe('resolveJwtSecret', () => {
  it('returns configured JWT_SECRET directly when at least 32 bytes', () => {
    const strongSecret = 'a-very-strong-jwt-secret-key-with-at-least-32-bytes';
    expect(resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: strongSecret })).toBe(
      strongSecret,
    );
  });

  it('deterministically stretches short JWT_SECRET values to 256-bit hex instead of crashing', () => {
    const first = resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: 'short-secret' });
    const second = resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: 'short-secret' });
    expect(first).toBe(second);
    expect(Buffer.byteLength(first, 'utf8')).toBeGreaterThanOrEqual(32);
  });

  it('supports JWT_ACCESS_SECRET / AUTH_SECRET aliases and derives stable key from DATABASE_URL in production without throwing', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const fromAlias = resolveJwtSecret({
        NODE_ENV: 'production',
        JWT_ACCESS_SECRET: 'alias-secret-that-is-over-thirty-two-bytes-long',
      });
      expect(fromAlias).toBe('alias-secret-that-is-over-thirty-two-bytes-long');

      const derived1 = resolveJwtSecret({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@host/db',
      });
      const derived2 = resolveJwtSecret({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@host/db',
      });
      expect(derived1).toBe(derived2);
      expect(Buffer.byteLength(derived1, 'utf8')).toBe(64);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
