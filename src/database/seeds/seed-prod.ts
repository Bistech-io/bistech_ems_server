import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import * as argon2 from 'argon2';
import { PERMISSIONS, ROLE_DEFINITIONS } from './rbac-catalog.js';

const WEAK_PASSWORDS = new Set([
  'password123!',
  'password',
  'password123',
  'admin123',
  'admin1234',
  '12345678',
  'changeme',
  'changeme123',
]);

export interface ProductionSeedOptions {
  connectionString: string;
  orgName: string;
  orgSlug: string;
  orgTimezone: string;
  employeeCodePrefix: string;
  skipAdmin: boolean;
  adminUsername: string;
  adminEmail?: string;
  adminName: string;
  adminPassword?: string;
}

/** Validates required database URL and optional initial Super Admin credentials. */
export function resolveProductionSeedConfig(
  env: NodeJS.ProcessEnv = process.env,
  argv: string[] = process.argv.slice(2),
): ProductionSeedOptions {
  const connectionString = (env.DATABASE_URL_UNPOOLED || env.DATABASE_URL || '').trim();
  if (!connectionString) {
    throw new Error(
      'Missing DATABASE_URL_UNPOOLED or DATABASE_URL. Production seed refuses to fall back to localhost.',
    );
  }

  const orgName = (env.BOOTSTRAP_ORG_NAME || 'BisTech').trim();
  const orgSlug = (env.BOOTSTRAP_ORG_SLUG || 'bistech').trim().toLowerCase();
  const orgTimezone = (env.BOOTSTRAP_ORG_TIMEZONE || 'Asia/Dhaka').trim();
  const employeeCodePrefix = (env.BOOTSTRAP_EMPLOYEE_CODE_PREFIX || 'BST').trim().toUpperCase();

  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(orgSlug)) {
    throw new Error(`Invalid BOOTSTRAP_ORG_SLUG "${orgSlug}". Must match ^[a-z0-9]+(-[a-z0-9]+)*$.`);
  }
  if (!/^[A-Z]{2,6}$/.test(employeeCodePrefix)) {
    throw new Error(
      `Invalid BOOTSTRAP_EMPLOYEE_CODE_PREFIX "${employeeCodePrefix}". Must match ^[A-Z]{2,6}$.`,
    );
  }

  const skipAdmin = argv.includes('--roles-only') || env.BOOTSTRAP_SKIP_ADMIN === 'true';
  const adminUsername = (env.BOOTSTRAP_ADMIN_USERNAME || 'admin').trim().toLowerCase();
  const adminEmail = env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
  const adminName = (env.BOOTSTRAP_ADMIN_NAME || 'System Administrator').trim();
  const adminPassword = env.BOOTSTRAP_ADMIN_PASSWORD;

  return {
    connectionString,
    orgName,
    orgSlug,
    orgTimezone,
    employeeCodePrefix,
    skipAdmin,
    adminUsername,
    adminEmail,
    adminName,
    adminPassword,
  };
}

/** Validates credentials when creating the first Super Admin user on an empty org. */
export function validateBootstrapAdminCredentials(email?: string, password?: string): {
  email: string;
  password: string;
} {
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error(
      'No super_admin user exists yet. Set a valid BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD (or pass --roles-only to seed permissions and system roles without creating an admin user).',
    );
  }
  if (!password || password.length < 12) {
    throw new Error(
      'BOOTSTRAP_ADMIN_PASSWORD must be at least 12 characters long when creating the initial super_admin.',
    );
  }
  if (WEAK_PASSWORDS.has(password.trim().toLowerCase())) {
    throw new Error(
      'BOOTSTRAP_ADMIN_PASSWORD matches a banned placeholder/demo password. Use a unique high-entropy password.',
    );
  }

  return { email, password };
}

/**
 * Idempotent production bootstrap:
 * 1. Upserts the 32 canonical permissions
 * 2. Ensures the initial organization exists (without overwriting existing prod org settings)
 * 3. Upserts the 4 built-in system roles and their role_permissions
 * 4. Creates the initial super_admin user only if none exists yet (never resets existing users)
 */
export async function runProductionSeed(
  prisma: PrismaClient,
  config: ProductionSeedOptions,
): Promise<{
  organizationSlug: string;
  permissionsCount: number;
  rolesCount: number;
  adminCreated: boolean;
  adminUsername: string | null;
}> {
  for (const perm of PERMISSIONS) {
    await prisma.permission.upsert({
      where: { key: perm.key },
      update: { description: perm.description },
      create: { key: perm.key, description: perm.description },
    });
  }

  const dbPermissions = await prisma.permission.findMany();
  const permMap = new Map(dbPermissions.map((p) => [p.key, p.id]));

  const org = await prisma.organization.upsert({
    where: { slug: config.orgSlug },
    update: {},
    create: {
      name: config.orgName,
      slug: config.orgSlug,
      timezone: config.orgTimezone,
      employeeCodePrefix: config.employeeCodePrefix,
      lastEmployeeNumber: 0,
      settings: {
        workStart: '10:00',
        graceMinutes: 15,
        workEnd: '18:30',
        weekendDays: [5, 6],
      },
    },
  });

  const roleMap = new Map<string, string>();
  for (const roleDef of ROLE_DEFINITIONS) {
    const role = await prisma.role.upsert({
      where: {
        organizationId_name: {
          organizationId: org.id,
          name: roleDef.name,
        },
      },
      update: {
        description: roleDef.description,
        isSystem: roleDef.isSystem,
      },
      create: {
        organizationId: org.id,
        name: roleDef.name,
        description: roleDef.description,
        isSystem: roleDef.isSystem,
      },
    });

    roleMap.set(roleDef.name, role.id);

    for (const p of roleDef.permissions) {
      const permId = permMap.get(p.key);
      if (!permId) continue;
      await prisma.rolePermission.upsert({
        where: {
          roleId_permissionId: {
            roleId: role.id,
            permissionId: permId,
          },
        },
        update: { scope: p.scope },
        create: {
          roleId: role.id,
          permissionId: permId,
          scope: p.scope,
        },
      });
    }
  }

  const superAdminRoleId = roleMap.get('super_admin')!;
  const existingSuperAdmin = await prisma.userRole.findFirst({
    where: {
      organizationId: org.id,
      roleId: superAdminRoleId,
    },
    select: { userId: true },
  });

  let adminCreated = false;
  let adminUsername: string | null = null;

  if (!existingSuperAdmin && !config.skipAdmin) {
    const { email, password } = validateBootstrapAdminCredentials(
      config.adminEmail,
      config.adminPassword,
    );
    const passwordHash = await argon2.hash(password, {
      type: argon2.argon2id,
    });

    const createdUser = await prisma.user.create({
      data: {
        organizationId: org.id,
        username: config.adminUsername,
        email,
        displayName: config.adminName,
        passwordHash,
        accountStatus: 'active',
      },
    });

    await prisma.userRole.create({
      data: {
        organizationId: org.id,
        userId: createdUser.id,
        roleId: superAdminRoleId,
        assignedBy: createdUser.id,
      },
    });

    adminCreated = true;
    adminUsername = createdUser.username;
  }

  return {
    organizationSlug: org.slug,
    permissionsCount: PERMISSIONS.length,
    rolesCount: ROLE_DEFINITIONS.length,
    adminCreated,
    adminUsername,
  };
}

async function main() {
  const config = resolveProductionSeedConfig();
  const pool = new Pool({ connectionString: config.connectionString });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  try {
    console.log('--- Starting Production Bootstrap Seed ---');
    const summary = await runProductionSeed(prisma, config);
    console.log('Production bootstrap completed:', summary);
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

const isEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  main().catch((err) => {
    console.error('Production seed failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
