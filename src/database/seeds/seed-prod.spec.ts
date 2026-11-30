import { describe, expect, it, vi } from 'vitest';
import {
  resolveProductionSeedConfig,
  runProductionSeed,
  validateBootstrapAdminCredentials,
} from './seed-prod.js';

describe('Production Seed Config & Guardrails', () => {
  it('requires DATABASE_URL_UNPOOLED or DATABASE_URL without localhost fallback', () => {
    expect(() => resolveProductionSeedConfig({}, [])).toThrow(
      /Missing DATABASE_URL_UNPOOLED or DATABASE_URL/i,
    );
  });

  it('prefers DATABASE_URL_UNPOOLED over DATABASE_URL and supports --roles-only', () => {
    const config = resolveProductionSeedConfig(
      {
        DATABASE_URL: 'postgresql://user:pw@ep-pooler.neon.tech/neondb?sslmode=require',
        DATABASE_URL_UNPOOLED: 'postgresql://user:pw@ep-direct.neon.tech/neondb?sslmode=require',
        BOOTSTRAP_ORG_NAME: 'Acme Corp',
        BOOTSTRAP_ORG_SLUG: 'acme',
      },
      ['--roles-only'],
    );

    expect(config.connectionString).toContain('ep-direct.neon.tech');
    expect(config.orgName).toBe('Acme Corp');
    expect(config.orgSlug).toBe('acme');
    expect(config.skipAdmin).toBe(true);
  });

  it('rejects weak/demo passwords and missing email for initial super_admin', () => {
    expect(() => validateBootstrapAdminCredentials(undefined, 'VeryStrongPass#2026')).toThrow(
      /BOOTSTRAP_ADMIN_EMAIL/i,
    );
    expect(() => validateBootstrapAdminCredentials('admin@company.com', 'short')).toThrow(
      /at least 12 characters/i,
    );
    expect(() => validateBootstrapAdminCredentials('admin@company.com', 'Password123!')).toThrow(
      /banned placeholder\/demo password/i,
    );
    expect(
      validateBootstrapAdminCredentials('ops@company.com', 'Ultra-Strong-Prod-Pass-987!'),
    ).toEqual({
      email: 'ops@company.com',
      password: 'Ultra-Strong-Prod-Pass-987!',
    });
  });

  it('does not reset or recreate super_admin when one already exists', async () => {
    const mockPrisma = {
      permission: {
        upsert: vi.fn().mockResolvedValue({}),
        findMany: vi.fn().mockResolvedValue([{ id: 'perm-1', key: 'user.read' }]),
      },
      organization: {
        upsert: vi.fn().mockResolvedValue({ id: 'org-1', slug: 'bistech' }),
      },
      role: {
        upsert: vi.fn().mockResolvedValue({ id: 'role-1' }),
      },
      rolePermission: {
        upsert: vi.fn().mockResolvedValue({}),
      },
      userRole: {
        findFirst: vi.fn().mockResolvedValue({ userId: 'existing-admin-id' }),
        create: vi.fn(),
      },
      user: {
        create: vi.fn(),
      },
    };

    const result = await runProductionSeed(mockPrisma as never, {
      connectionString: 'postgresql://user:pw@ep-direct.neon.tech/neondb?sslmode=require',
      orgName: 'BisTech',
      orgSlug: 'bistech',
      orgTimezone: 'Asia/Dhaka',
      employeeCodePrefix: 'BST',
      skipAdmin: false,
      adminUsername: 'admin',
      adminName: 'Admin',
    });

    expect(result.adminCreated).toBe(false);
    expect(result.permissionsCount).toBe(32);
    expect(result.rolesCount).toBe(4);
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
    expect(mockPrisma.userRole.create).not.toHaveBeenCalled();
    expect(mockPrisma.organization.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: {},
      }),
    );
  });
});
