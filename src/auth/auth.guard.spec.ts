import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AuthGuard } from './auth.guard.js';
import type { AuthService } from './auth.service.js';

function run(roles: string[], method: string) {
  const authService = {
    verifyAccessToken: vi.fn().mockResolvedValue({
      sub: 'user-1',
      orgId: 'org-1',
      sessionId: 'sess-1',
      roles: ['super_admin'],
    }),
    resolveAccessContext: vi.fn().mockResolvedValue({ roles, permissions: {} }),
  } as unknown as AuthService;
  const request = { method, cookies: { ems_access: 'token' }, headers: {} };
  const context = {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return new AuthGuard(authService).canActivate(context);
}

describe('AuthGuard guest access', () => {
  it.each(['GET', 'HEAD', 'OPTIONS'])('lets guests make %s requests', async (method) => {
    await expect(run(['guest'], method)).resolves.toBe(true);
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('rejects %s requests from guests', async (method) => {
    await expect(run(['guest'], method)).rejects.toThrow(ForbiddenException);
  });

  it('stays view-only even if a guest also holds an admin role', async () => {
    await expect(run(['super_admin', 'guest'], 'POST')).rejects.toThrow(ForbiddenException);
  });

  it('does not affect other roles', async () => {
    await expect(run(['employee'], 'POST')).resolves.toBe(true);
  });
});
