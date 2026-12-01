import { createHash, createHmac } from 'node:crypto';

const DEFAULT_FALLBACK_JWT_SECRET =
  'bistech-ems-super-secret-key-32-bytes-minimum!';

export function resolveJwtSecret(env: NodeJS.ProcessEnv = process.env): string {
  const configured =
    env.JWT_SECRET?.trim() ||
    env.JWT_ACCESS_SECRET?.trim() ||
    env.AUTH_SECRET?.trim() ||
    env.NEXTAUTH_SECRET?.trim();

  if (configured) {
    if (Buffer.byteLength(configured, 'utf8') >= 32) {
      return configured;
    }
    // Stretch shorter configured secrets deterministically to a 256-bit key for HS256
    return createHash('sha256').update(configured, 'utf8').digest('hex');
  }

  // Derive a stable environment-scoped 256-bit key when no explicit JWT_SECRET is set
  // so Vercel Preview/Production serverless instances stay consistent without crashing on boot.
  const dbUrl = env.DATABASE_URL?.trim();
  if (dbUrl) {
    if (env.NODE_ENV === 'production') {
      console.warn(
        '[Auth] JWT_SECRET is not set; using deterministic derived signing key. Configure a 32+ byte JWT_SECRET in production for key rotation.',
      );
    }
    return createHmac('sha256', 'bistech-ems-jwt-signing-key-v1')
      .update(dbUrl, 'utf8')
      .digest('hex');
  }

  return DEFAULT_FALLBACK_JWT_SECRET;
}

export const AUTH_CONSTANTS = {
  JWT_SECRET: resolveJwtSecret(),
  JWT_EXPIRES_IN: '7d',
  REFRESH_TOKEN_DAYS: 7,
  ABSOLUTE_SESSION_DAYS: 30,
  COOKIE_ACCESS_NAME: 'ems_access',
  COOKIE_REFRESH_NAME: 'ems_refresh',
  COOKIE_RESET_NAME: 'ems_reset',
  COOKIE_ACCESS_MAX_AGE_MS: 7 * 24 * 60 * 60 * 1000, // 7 days
  COOKIE_REFRESH_MAX_AGE_MS: 7 * 24 * 60 * 60 * 1000, // 7 days
  COOKIE_RESET_MAX_AGE_MS: 15 * 60 * 1000, // 15 mins
  MAX_FAILED_LOGIN_ATTEMPTS: 5,
  LOCKOUT_DURATION_MS: 15 * 60 * 1000, // 15 mins
  OTP_TTL_MS: 10 * 60 * 1000, // 10 mins
  OTP_MAX_ATTEMPTS: 5,
  OTP_COOLDOWN_MS: 60 * 1000, // 60 secs
  RESET_TOKEN_TTL_MS: 15 * 60 * 1000, // 15 mins
} as const;
