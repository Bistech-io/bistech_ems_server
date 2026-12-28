import type { PoolConfig } from 'pg';

function readPositiveInt(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/**
 * Opening a connection costs several network round trips (TCP, TLS, authentication), so idle
 * connections are kept between requests instead of being closed after the 10s `pg` default.
 *
 * The idle limit stays below Neon's 5-minute auto-suspend, and is shorter on Vercel, where a
 * frozen instance cannot notice that its connections were closed by the other side.
 */
export function buildPoolConfig(
  connectionString: string,
  env: NodeJS.ProcessEnv = process.env,
): PoolConfig {
  return {
    connectionString,
    max: readPositiveInt(env.DB_POOL_MAX, 10),
    idleTimeoutMillis: readPositiveInt(env.DB_POOL_IDLE_MS, env.VERCEL ? 60_000 : 240_000),
    connectionTimeoutMillis: 15_000,
    keepAlive: true,
  };
}
