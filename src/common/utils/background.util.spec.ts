import { afterEach, describe, expect, it, vi } from 'vitest';
import { runInBackground } from './background.util.js';

const CONTEXT = Symbol.for('@vercel/request-context');

describe('runInBackground', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    delete (globalThis as Record<symbol, unknown>)[CONTEXT];
  });

  it('does not wait for the task on a long-running server', async () => {
    vi.stubEnv('VERCEL', '');
    let finish!: () => void;
    const task = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));

    await runInBackground('Slow email', task);

    expect(task).toHaveBeenCalledTimes(1);
    finish();
  });

  it('hands the task to waitUntil on Vercel', async () => {
    vi.stubEnv('VERCEL', '1');
    const waitUntil = vi.fn();
    (globalThis as Record<symbol, unknown>)[CONTEXT] = { get: () => ({ waitUntil }) };

    await runInBackground('Email', () => new Promise(() => {}));

    expect(waitUntil).toHaveBeenCalledWith(expect.any(Promise));
  });

  it('waits on Vercel when waitUntil is unavailable so work is not lost', async () => {
    vi.stubEnv('VERCEL', '1');
    let done = false;

    await runInBackground('Email', async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      done = true;
    });

    expect(done).toBe(true);
  });

  it('never throws when the task fails', async () => {
    vi.stubEnv('VERCEL', '1');
    await expect(
      runInBackground('Email', () => Promise.reject(new Error('SMTP down'))),
    ).resolves.toBeUndefined();
  });
});
