import { Logger } from '@nestjs/common';

const logger = new Logger('BackgroundTask');

interface VercelRequestContext {
  waitUntil?: (promise: Promise<unknown>) => void;
}

function getVercelWaitUntil(): VercelRequestContext['waitUntil'] {
  const holder = (globalThis as Record<symbol, unknown>)[
    Symbol.for('@vercel/request-context')
  ] as { get?: () => VercelRequestContext | undefined } | undefined;
  return holder?.get?.()?.waitUntil;
}

/**
 * Starts best-effort work (e.g. notification emails) without making the caller wait for it.
 * Failures are logged, never thrown.
 *
 * - Long-running Node server: the work simply continues after the response is sent.
 * - Vercel: the instance may freeze once the response is sent, so the work is handed to
 *   `waitUntil`; when that is unavailable the work is awaited so nothing is silently lost.
 */
export async function runInBackground(
  label: string,
  task: () => Promise<unknown>,
): Promise<void> {
  const work = (async () => {
    try {
      await task();
    } catch (err) {
      logger.warn(`${label} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  })();

  const waitUntil = getVercelWaitUntil();
  if (waitUntil) {
    waitUntil(work);
    return;
  }
  if (process.env.VERCEL) {
    await work;
  }
}
