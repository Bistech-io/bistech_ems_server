import 'dotenv/config';
import { PrismaClient, EmploymentType, EmploymentStatus } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import * as argon2 from 'argon2';
import { PERMISSIONS, ROLE_DEFINITIONS } from './rbac-catalog.js';

if (process.env.NODE_ENV === 'production') {
  throw new Error(
    'Refusing to run dev/demo fixture seed (seed-bootstrap.ts) in NODE_ENV=production. Use `npm run seed:prod` instead.',
  );
}

const connectionString =
  process.env.DATABASE_URL_UNPOOLED ||
  process.env.DATABASE_URL ||
  'postgresql://ems_app:postgres@localhost:5432/ems?schema=public';

const pool = new Pool({ connectionString });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

async function seed() {
  console.log('--- Starting Bootstrap Seed ---');

  // 1. Seed Permissions
  console.log('Seeding 32 permissions...');
  for (const perm of PERMISSIONS) {
    await prisma.permission.upsert({
      where: { key: perm.key },
      update: { description: perm.description },
      create: { key: perm.key, description: perm.description },
    });
  }
  const dbPermissions = await prisma.permission.findMany();
  const permMap = new Map(dbPermissions.map((p) => [p.key, p.id]));

  // 2. Seed Default Organization
  console.log('Seeding default organization (bistech)...');
  const org = await prisma.organization.upsert({
    where: { slug: 'bistech' },
    update: {
      name: 'BisTech',
      employeeCodePrefix: 'BST',
      lastEmployeeNumber: 1003,
    },
    create: {
      name: 'BisTech',
      slug: 'bistech',
      timezone: 'Asia/Dhaka',
      employeeCodePrefix: 'BST',
      lastEmployeeNumber: 1003,
      settings: {
        workStart: '10:00',
        graceMinutes: 15,
        workEnd: '18:30',
        weekendDays: [5, 6],
      },
    },
  });

  // 3. Seed System Roles & Role Permissions
  console.log('Seeding system roles & role permissions...');
  const roleMap = new Map<string, string>();
  for (const roleDef of ROLE_DEFINITIONS) {
    const role = await prisma.role.upsert({
      where: {
        organizationId_name: {
          organizationId: org.id,
          name: roleDef.name,
        },
      },
      update: { description: roleDef.description, isSystem: roleDef.isSystem },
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

  // 4. Seed Departments
  console.log('Seeding departments...');
  const deptEngineering = await prisma.department.upsert({
    where: {
      organizationId_name: {
        organizationId: org.id,
        name: 'Engineering',
      },
    },
    update: { description: 'Software Engineering and Product Development' },
    create: {
      organizationId: org.id,
      name: 'Engineering',
      description: 'Software Engineering and Product Development',
    },
  });

  const deptHR = await prisma.department.upsert({
    where: {
      organizationId_name: {
        organizationId: org.id,
        name: 'Human Resources',
      },
    },
    update: { description: 'People Operations, Talent, and Culture' },
    create: {
      organizationId: org.id,
      name: 'Human Resources',
      description: 'People Operations, Talent, and Culture',
    },
  });

  const deptManagement = await prisma.department.upsert({
    where: {
      organizationId_name: {
        organizationId: org.id,
        name: 'Management',
      },
    },
    update: { description: 'Executive and Operations Leadership' },
    create: {
      organizationId: org.id,
      name: 'Management',
      description: 'Executive and Operations Leadership',
    },
  });

  // 5. Seed Designations
  console.log('Seeding designations...');
  const desigHRManager = await prisma.designation.upsert({
    where: {
      organizationId_title: {
        organizationId: org.id,
        title: 'HR Manager',
      },
    },
    update: {},
    create: {
      organizationId: org.id,
      title: 'HR Manager',
    },
  });

  const desigLeadEng = await prisma.designation.upsert({
    where: {
      organizationId_title: {
        organizationId: org.id,
        title: 'Lead Engineer',
      },
    },
    update: {},
    create: {
      organizationId: org.id,
      title: 'Lead Engineer',
    },
  });

  const desigSoftwareEng = await prisma.designation.upsert({
    where: {
      organizationId_title: {
        organizationId: org.id,
        title: 'Software Engineer',
      },
    },
    update: {},
    create: {
      organizationId: org.id,
      title: 'Software Engineer',
    },
  });

  const desigExecutive = await prisma.designation.upsert({
    where: {
      organizationId_title: {
        organizationId: org.id,
        title: 'Executive',
      },
    },
    update: {},
    create: {
      organizationId: org.id,
      title: 'Executive',
    },
  });

  const defaultPasswordHash = await argon2.hash('Password123!', {
    type: argon2.argon2id,
  });

  // 6. Seed Accounts & Employees
  console.log('Seeding the 4 primary accounts and employees...');

  // 6.1 Super Admin (`admin` / `Password123!`)
  const adminUser = await prisma.user.upsert({
    where: {
      organizationId_username: {
        organizationId: org.id,
        username: 'admin',
      },
    },
    update: {
      email: 'admin@bistech.io',
      displayName: 'BisTech Admin',
      passwordHash: defaultPasswordHash,
      accountStatus: 'active',
      failedLoginCount: 0,
      lockedUntil: null,
    },
    create: {
      organizationId: org.id,
      username: 'admin',
      email: 'admin@bistech.io',
      displayName: 'BisTech Admin',
      passwordHash: defaultPasswordHash,
      accountStatus: 'active',
    },
  });

  await prisma.userRole.upsert({
    where: {
      userId_roleId: {
        userId: adminUser.id,
        roleId: roleMap.get('super_admin')!,
      },
    },
    update: {
      organizationId: org.id,
      assignedBy: adminUser.id,
    },
    create: {
      organizationId: org.id,
      userId: adminUser.id,
      roleId: roleMap.get('super_admin')!,
      assignedBy: adminUser.id,
    },
  });

  // 6.2 HR Manager (`hr` / `Password123!`) -> BST-1001
  const hrUser = await prisma.user.upsert({
    where: {
      organizationId_username: {
        organizationId: org.id,
        username: 'hr',
      },
    },
    update: {
      email: 'hr@bistech.io',
      displayName: 'Nadia Rahman',
      passwordHash: defaultPasswordHash,
      accountStatus: 'active',
      failedLoginCount: 0,
      lockedUntil: null,
    },
    create: {
      organizationId: org.id,
      username: 'hr',
      email: 'hr@bistech.io',
      displayName: 'Nadia Rahman',
      passwordHash: defaultPasswordHash,
      accountStatus: 'active',
    },
  });

  await prisma.userRole.upsert({
    where: {
      userId_roleId: {
        userId: hrUser.id,
        roleId: roleMap.get('hr_manager')!,
      },
    },
    update: {
      organizationId: org.id,
      assignedBy: adminUser.id,
    },
    create: {
      organizationId: org.id,
      userId: hrUser.id,
      roleId: roleMap.get('hr_manager')!,
      assignedBy: adminUser.id,
    },
  });

  const hrEmployee = await prisma.employee.upsert({
    where: { userId: hrUser.id },
    update: {
      employeeCode: 'BST-1001',
      firstName: 'Nadia',
      lastName: 'Rahman',
      workEmail: 'hr@bistech.io',
      phone: '+8801711000001',
      departmentId: deptHR.id,
      designationId: desigHRManager.id,
      employmentType: EmploymentType.full_time,
      employmentStatus: EmploymentStatus.active,
      joiningDate: new Date('2024-01-15'),
    },
    create: {
      organizationId: org.id,
      userId: hrUser.id,
      employeeCode: 'BST-1001',
      firstName: 'Nadia',
      lastName: 'Rahman',
      workEmail: 'hr@bistech.io',
      phone: '+8801711000001',
      departmentId: deptHR.id,
      designationId: desigHRManager.id,
      employmentType: EmploymentType.full_time,
      employmentStatus: EmploymentStatus.active,
      joiningDate: new Date('2024-01-15'),
    },
  });

  await prisma.employeeProfile.upsert({
    where: { employeeId: hrEmployee.id },
    update: { city: 'Dhaka', countryCode: 'BD' },
    create: {
      organizationId: org.id,
      employeeId: hrEmployee.id,
      city: 'Dhaka',
      countryCode: 'BD',
    },
  });

  // 6.3 Department Head (`head` / `Password123!`) -> BST-1002
  const headUser = await prisma.user.upsert({
    where: {
      organizationId_username: {
        organizationId: org.id,
        username: 'head',
      },
    },
    update: {
      email: 'head@bistech.io',
      displayName: 'Farhan Ahmed',
      passwordHash: defaultPasswordHash,
      accountStatus: 'active',
      failedLoginCount: 0,
      lockedUntil: null,
    },
    create: {
      organizationId: org.id,
      username: 'head',
      email: 'head@bistech.io',
      displayName: 'Farhan Ahmed',
      passwordHash: defaultPasswordHash,
      accountStatus: 'active',
    },
  });

  await prisma.userRole.upsert({
    where: {
      userId_roleId: {
        userId: headUser.id,
        roleId: roleMap.get('dept_head')!,
      },
    },
    update: {
      organizationId: org.id,
      assignedBy: adminUser.id,
    },
    create: {
      organizationId: org.id,
      userId: headUser.id,
      roleId: roleMap.get('dept_head')!,
      assignedBy: adminUser.id,
    },
  });

  const headEmployee = await prisma.employee.upsert({
    where: { userId: headUser.id },
    update: {
      employeeCode: 'BST-1002',
      firstName: 'Farhan',
      lastName: 'Ahmed',
      workEmail: 'head@bistech.io',
      phone: '+8801711000002',
      departmentId: deptEngineering.id,
      designationId: desigLeadEng.id,
      employmentType: EmploymentType.full_time,
      employmentStatus: EmploymentStatus.active,
      joiningDate: new Date('2024-02-01'),
    },
    create: {
      organizationId: org.id,
      userId: headUser.id,
      employeeCode: 'BST-1002',
      firstName: 'Farhan',
      lastName: 'Ahmed',
      workEmail: 'head@bistech.io',
      phone: '+8801711000002',
      departmentId: deptEngineering.id,
      designationId: desigLeadEng.id,
      employmentType: EmploymentType.full_time,
      employmentStatus: EmploymentStatus.active,
      joiningDate: new Date('2024-02-01'),
    },
  });

  await prisma.employeeProfile.upsert({
    where: { employeeId: headEmployee.id },
    update: { city: 'Dhaka', countryCode: 'BD' },
    create: {
      organizationId: org.id,
      employeeId: headEmployee.id,
      city: 'Dhaka',
      countryCode: 'BD',
    },
  });

  // Assign Farhan Ahmed as Department Head of Engineering
  await prisma.department.update({
    where: { id: deptEngineering.id },
    data: { headEmployeeId: headEmployee.id },
  });

  // 6.4 Standard Employee (`employee` / `Password123!`) -> BST-1003
  const standardUser = await prisma.user.upsert({
    where: {
      organizationId_username: {
        organizationId: org.id,
        username: 'employee',
      },
    },
    update: {
      email: 'employee@bistech.io',
      displayName: 'Mehedi Alam',
      passwordHash: defaultPasswordHash,
      accountStatus: 'active',
      failedLoginCount: 0,
      lockedUntil: null,
    },
    create: {
      organizationId: org.id,
      username: 'employee',
      email: 'employee@bistech.io',
      displayName: 'Mehedi Alam',
      passwordHash: defaultPasswordHash,
      accountStatus: 'active',
    },
  });

  await prisma.userRole.upsert({
    where: {
      userId_roleId: {
        userId: standardUser.id,
        roleId: roleMap.get('employee')!,
      },
    },
    update: {
      organizationId: org.id,
      assignedBy: adminUser.id,
    },
    create: {
      organizationId: org.id,
      userId: standardUser.id,
      roleId: roleMap.get('employee')!,
      assignedBy: adminUser.id,
    },
  });

  const standardEmployee = await prisma.employee.upsert({
    where: { userId: standardUser.id },
    update: {
      employeeCode: 'BST-1003',
      firstName: 'Mehedi',
      lastName: 'Alam',
      workEmail: 'employee@bistech.io',
      phone: '+8801711000003',
      departmentId: deptEngineering.id,
      designationId: desigSoftwareEng.id,
      employmentType: EmploymentType.full_time,
      employmentStatus: EmploymentStatus.active,
      joiningDate: new Date('2024-03-01'),
    },
    create: {
      organizationId: org.id,
      userId: standardUser.id,
      employeeCode: 'BST-1003',
      firstName: 'Mehedi',
      lastName: 'Alam',
      workEmail: 'employee@bistech.io',
      phone: '+8801711000003',
      departmentId: deptEngineering.id,
      designationId: desigSoftwareEng.id,
      employmentType: EmploymentType.full_time,
      employmentStatus: EmploymentStatus.active,
      joiningDate: new Date('2024-03-01'),
    },
  });

  await prisma.employeeProfile.upsert({
    where: { employeeId: standardEmployee.id },
    update: { city: 'Dhaka', countryCode: 'BD' },
    create: {
      organizationId: org.id,
      employeeId: standardEmployee.id,
      city: 'Dhaka',
      countryCode: 'BD',
    },
  });

  // Seed locked test user for E2E lockout verification
  await prisma.user.upsert({
    where: {
      organizationId_username: {
        organizationId: org.id,
        username: 'locked',
      },
    },
    update: {
      email: 'locked@bistech.io',
      displayName: 'Locked User',
      passwordHash: defaultPasswordHash,
      accountStatus: 'active',
      failedLoginCount: 5,
      lockedUntil: new Date(Date.now() + 60 * 60 * 1000),
    },
    create: {
      organizationId: org.id,
      username: 'locked',
      email: 'locked@bistech.io',
      displayName: 'Locked User',
      passwordHash: defaultPasswordHash,
      accountStatus: 'active',
      failedLoginCount: 5,
      lockedUntil: new Date(Date.now() + 60 * 60 * 1000),
    },
  });

  console.log('Bootstrap seed completed successfully!');
  console.log({
    organization: org.slug,
    accounts: [
      { role: 'super_admin', username: 'admin', employeeCode: null },
      { role: 'hr_manager', username: 'hr', employeeCode: 'BST-1001' },
      { role: 'dept_head', username: 'head', employeeCode: 'BST-1002' },
      { role: 'employee', username: 'employee', employeeCode: 'BST-1003' },
    ],
  });
}

seed()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
