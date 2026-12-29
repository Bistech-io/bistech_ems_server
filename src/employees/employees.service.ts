import {
  Injectable,
  Optional,
  ConflictException,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import * as argon2 from 'argon2';
import {
  EmploymentType,
  EmploymentStatus,
  HistoryEventType,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import { MailService } from '../common/mail/mail.service.js';
import { runInBackground } from '../common/utils/background.util.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import {
  GUEST_ROLE_NAME,
  isDepartmentHeadRole,
  isDepartmentHeadRoleName,
} from '../auth/role.utils.js';
import { hasPermission } from '../auth/permission.utils.js';
import { CreateEmployeeDto } from './dto/create-employee.dto.js';
import type { UpdateEmployeeAccountStatusDto } from './dto/account-status.dto.js';
import type { UpdateEmployeeDto } from './dto/update-employee.dto.js';
import type { AuthenticatedUser } from '../auth/auth.guard.js';

@Injectable()
export class EmployeesService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly mailService: MailService = new MailService(),
  ) {}

  async createEmployee(
    dto: CreateEmployeeDto,
    caller: AuthenticatedUser,
    idempotencyKey?: string,
  ) {
    const orgId = caller.organizationId;

    // 1. Role permission checks
    const canCreateEmployee = hasPermission(caller, 'employee.create', 'org');
    const canManageRoles = hasPermission(caller, 'role.manage', 'org');

    if (!canCreateEmployee) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'You do not have permission to create employees and accounts',
      });
    }

    const assignedRoles = dto.roles && dto.roles.length > 0 ? dto.roles : ['employee'];
    if (assignedRoles.some((r) => r !== 'employee') && !canManageRoles) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Only role administrators can assign extra roles during onboarding',
      });
    }

    if (assignedRoles.includes(GUEST_ROLE_NAME)) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'The guest role cannot be assigned to an employee',
      });
    }

    // 2. Validate department and designation
    const department = await this.prisma.department.findUnique({
      where: {
        organizationId_id: {
          organizationId: orgId,
          id: dto.departmentId,
        },
      },
    });

    if (!department || department.archivedAt) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Department not found in this organization',
      });
    }

    const designation = await this.prisma.designation.findUnique({
      where: {
        organizationId_id: {
          organizationId: orgId,
          id: dto.designationId,
        },
      },
    });

    if (!designation || designation.archivedAt) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Designation not found in this organization',
      });
    }

    // 3. Check duplicate email
    const normalizedEmail = dto.workEmail.trim().toLowerCase();
    const existingUserByEmail = await this.prisma.user.findUnique({
      where: {
        organizationId_email: {
          organizationId: orgId,
          email: normalizedEmail,
        },
      },
    });

    if (existingUserByEmail) {
      throw new ConflictException({
        code: 'CONFLICT',
        message: 'An account with this email address already exists in this workspace',
      });
    }

    // 4. Derive & check username
    const derivedUsername = (
      dto.username?.trim().toLowerCase() ||
      normalizedEmail.split('@')[0] ||
      `${dto.firstName.toLowerCase()}.${dto.lastName.toLowerCase()}`
    ).replace(/[^a-z0-9._-]/g, '');

    const existingUserByUsername = await this.prisma.user.findUnique({
      where: {
        organizationId_username: {
          organizationId: orgId,
          username: derivedUsername,
        },
      },
    });

    if (existingUserByUsername) {
      throw new ConflictException({
        code: 'CONFLICT',
        message: `Username '${derivedUsername}' is already taken in this workspace`,
      });
    }

    // 5. Hash password
    const rawPassword = dto.password || 'Password123!';
    const passwordHash = await argon2.hash(rawPassword, {
      type: argon2.argon2id,
    });

    const displayName = `${dto.firstName} ${dto.lastName}`.trim();

    // 6. Execute atomic transaction
    const result = await this.prisma.$transaction(async (tx) => {
      // 6.1 Lock organization and generate next employee number (BST-1001, BST-1002, etc.)
      const org = await tx.organization.findUniqueOrThrow({
        where: { id: orgId },
        select: {
          id: true,
          employeeCodePrefix: true,
          lastEmployeeNumber: true,
        },
      });

      const nextNumber = org.lastEmployeeNumber < 1000 ? 1001 : org.lastEmployeeNumber + 1;
      const employeeCode = `${org.employeeCodePrefix}-${nextNumber}`;

      await tx.organization.update({
        where: { id: orgId },
        data: { lastEmployeeNumber: nextNumber },
        select: { id: true },
      });

      // 6.2 Create User
      const user = await tx.user.create({
        data: {
          organizationId: orgId,
          username: derivedUsername,
          email: normalizedEmail,
          displayName,
          passwordHash,
          accountStatus: 'active',
        },
      });

      // 6.3 Assign Roles
      const persistedRoles: string[] = [];
      const assignedRoleIds = new Set<string>();
      for (const roleName of assignedRoles) {
        let role = await tx.role.findUnique({
          where: {
            organizationId_name: {
              organizationId: orgId,
              name:
                roleName === 'department_head' ? 'dept_head' : roleName,
            },
          },
        });

        if (!role && isDepartmentHeadRoleName(roleName)) {
          role = await tx.role.findUnique({
            where: {
              organizationId_name: {
                organizationId: orgId,
                name: 'department_head',
              },
            },
          });
        }

        if (!role) {
          throw new BadRequestException({
            code: 'VALIDATION_ERROR',
            message: `Role '${roleName}' does not exist in this organization`,
          });
        }

        if (!assignedRoleIds.has(role.id)) {
          assignedRoleIds.add(role.id);
          persistedRoles.push(role.name ?? roleName);
          await tx.userRole.create({
            data: {
              organizationId: orgId,
              userId: user.id,
              roleId: role.id,
              assignedBy: caller.userId,
            },
          });
        }
      }

      // 6.4 Create Employee
      const employee = await tx.employee.create({
        data: {
          organizationId: orgId,
          userId: user.id,
          employeeCode,
          firstName: dto.firstName,
          lastName: dto.lastName,
          workEmail: normalizedEmail,
          phone: dto.phone || null,
          departmentId: dto.departmentId,
          designationId: dto.designationId,
          employmentType: dto.employmentType as EmploymentType,
          employmentStatus: EmploymentStatus.active,
          joiningDate: new Date(dto.joiningDate),
        },
      });

      if (
        isDepartmentHeadRole(persistedRoles) &&
        !department.headEmployeeId &&
        tx.department?.update
      ) {
        await tx.department.update({
          where: {
            organizationId_id: {
              organizationId: orgId,
              id: department.id,
            },
          },
          data: { headEmployeeId: employee.id },
        });
      }

      // 6.5 Create Profile
      const prof = dto.personalProfile;
      await tx.employeeProfile.create({
        data: {
          organizationId: orgId,
          employeeId: employee.id,
          dateOfBirth: prof?.dateOfBirth ? new Date(prof.dateOfBirth) : null,
          personalEmail: prof?.personalEmail || null,
          personalPhone: prof?.personalPhone || null,
          addressLine: prof?.addressLine || null,
          city: prof?.city || null,
          countryCode: prof?.countryCode || null,
          emergencyContactName: prof?.emergencyContactName || null,
          emergencyContactPhone: prof?.emergencyContactPhone || null,
          emergencyContactRelation: prof?.emergencyContactRelation || null,
        },
      });

      // 6.6 Append Employment History
      await tx.employeeEmploymentHistory.create({
        data: {
          organizationId: orgId,
          employeeId: employee.id,
          eventType: HistoryEventType.hired,
          effectiveDate: new Date(dto.joiningDate),
          reason: 'Initial employee onboarding',
          changedBy: caller.userId,
          newValue: {
            departmentId: dto.departmentId,
            designationId: dto.designationId,
            employmentType: dto.employmentType,
          },
        },
      });

      // 6.7 Create Audit Log
      await tx.auditLog.create({
        data: {
          organizationId: orgId,
          actorUserId: caller.userId,
          action: 'employee.created',
          entityType: 'employee',
          entityId: employee.id,
          metadata: {
            employeeCode,
            username: derivedUsername,
            roles: persistedRoles.length > 0 ? persistedRoles : assignedRoles,
            idempotencyKey,
          },
        },
      });

      await NotificationsService.emitNotifications(tx, {
        organizationId: orgId,
        events: [
          {
            userId: user.id,
            type: 'employee.welcome',
            title: `Welcome to BisTech EMS, ${employee.firstName}!`,
            body: `${department.name} · ${designation.title} (${employeeCode})`,
            payload: {
              employeeId: employee.id,
              employeeCode,
              href: '/account/profile',
            },
            dedupeKey: `employee.welcome:${employee.id}`,
          },
        ],
      });

      return {
        id: employee.id,
        employeeCode,
        firstName: employee.firstName,
        lastName: employee.lastName,
        fullName: `${employee.firstName} ${employee.lastName}`.trim(),
        workEmail: employee.workEmail,
        phone: employee.phone,
        department: {
          id: department.id,
          name: department.name,
        },
        designation: {
          id: designation.id,
          title: designation.title,
        },
        employmentType: employee.employmentType,
        employmentStatus: employee.employmentStatus,
        joiningDate: employee.joiningDate,
        user: {
          id: user.id,
          username: user.username,
          displayName: user.displayName,
          email: user.email,
          accountStatus: user.accountStatus,
          roles: persistedRoles.length > 0 ? persistedRoles : assignedRoles,
        },
        createdAt: employee.createdAt,
      };
    });

    if (typeof this.mailService?.sendWelcomeOnboardingEmail === 'function') {
      await runInBackground('Welcome email', () =>
        this.mailService.sendWelcomeOnboardingEmail({
          to: result.workEmail,
          recipientName: result.fullName,
          username: result.user.username,
          employeeCode: result.employeeCode,
          departmentName: result.department.name,
          designationTitle: result.designation.title,
        }),
      );
    }

    return result;
  }

  async listEmployees(
    caller: AuthenticatedUser,
    params?: {
      departmentId?: string;
      employmentStatus?: EmploymentStatus;
      search?: string;
      page?: number;
      limit?: number;
    },
  ) {
    const orgId = caller.organizationId;
    const page = Math.max(Number(params?.page) || 1, 1);
    const limit = Math.min(Math.max(Number(params?.limit) || 20, 1), 100);
    const skip = (page - 1) * limit;

    const where: any = {
      organizationId: orgId,
    };

    const isHrOrAdmin = hasPermission(caller, 'employee.read', 'org');
    const isDeptHead =
      isDepartmentHeadRole(caller.roles) ||
      hasPermission(caller, 'employee.read', 'department');

    if (!isHrOrAdmin) {
      if (isDeptHead) {
        const callerEmp = await this.prisma.employee.findFirst({
          where: { organizationId: orgId, userId: caller.userId },
          select: {
            id: true,
            departmentsHeaded: {
              where: { organizationId: orgId, archivedAt: null },
              select: { id: true },
            },
          },
        });
        const headedIds = callerEmp?.departmentsHeaded.map((d) => d.id) ?? [];
        where.AND = [
          {
            OR: [
              ...(headedIds.length > 0 ? [{ departmentId: { in: headedIds } }] : []),
              { userId: caller.userId },
            ],
          },
        ];
      } else {
        where.userId = caller.userId;
      }
    }

    if (params?.departmentId) {
      where.departmentId = params.departmentId;
    }

    if (params?.employmentStatus) {
      where.employmentStatus = params.employmentStatus;
    }

    if (params?.search) {
      const search = params.search.trim();
      where.OR = [
        { firstName: { contains: search, mode: 'insensitive' } },
        { lastName: { contains: search, mode: 'insensitive' } },
        { employeeCode: { contains: search, mode: 'insensitive' } },
        { workEmail: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [total, items] = await Promise.all([
      this.prisma.employee.count({ where }),
      this.prisma.employee.findMany({
        where,
        skip,
        take: limit,
        include: {
          department: { select: { id: true, name: true } },
          designation: { select: { id: true, title: true } },
          user: {
            select: {
              id: true,
              username: true,
              displayName: true,
              email: true,
              accountStatus: true,
              userRoles: {
                select: {
                  role: { select: { name: true } },
                },
              },
            },
          },
        },
        orderBy: { employeeCode: 'asc' },
      }),
    ]);

    const data = items.map((e) => ({
      id: e.id,
      employeeCode: e.employeeCode,
      firstName: e.firstName,
      lastName: e.lastName,
      fullName: `${e.firstName} ${e.lastName}`.trim(),
      workEmail: e.workEmail,
      phone: e.phone,
      department: e.department,
      designation: e.designation,
      employmentType: e.employmentType,
      employmentStatus: e.employmentStatus,
      joiningDate: e.joiningDate,
      user: {
        id: e.user.id,
        username: e.user.username,
        displayName: e.user.displayName,
        email: e.user.email,
        accountStatus: e.user.accountStatus,
        roles: e.user.userRoles.map((ur) => ur.role.name),
      },
      createdAt: e.createdAt,
    }));

    return {
      items: data,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async getEmployeeById(id: string, caller: AuthenticatedUser) {
    const employee = await this.prisma.employee.findUnique({
      where: {
        organizationId_id: {
          organizationId: caller.organizationId,
          id,
        },
      },
      include: {
        department: { select: { id: true, name: true } },
        designation: { select: { id: true, title: true } },
        user: {
          select: {
            id: true,
            username: true,
            displayName: true,
            email: true,
            accountStatus: true,
            userRoles: {
              select: {
                role: { select: { name: true } },
              },
            },
          },
        },
        profile: true,
      },
    });

    if (!employee) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Employee record not found',
      });
    }

    const isHrOrAdmin = hasPermission(caller, 'employee.read', 'org');
    const isOwner = employee.user.id === caller.userId;

    if (!isHrOrAdmin && !isOwner) {
      let isManagedHead = false;
      if (
        isDepartmentHeadRole(caller.roles) ||
        hasPermission(caller, 'employee.read', 'department')
      ) {
        const headed = await this.prisma.department.findFirst({
          where: {
            organizationId: caller.organizationId,
            id: employee.department.id,
            archivedAt: null,
            headEmployee: { userId: caller.userId },
          },
          select: { id: true },
        });
        isManagedHead = Boolean(headed);
      }

      if (!isManagedHead) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Employee record not found',
        });
      }
    }

    return {
      id: employee.id,
      employeeCode: employee.employeeCode,
      firstName: employee.firstName,
      lastName: employee.lastName,
      fullName: `${employee.firstName} ${employee.lastName}`.trim(),
      workEmail: employee.workEmail,
      phone: employee.phone,
      department: employee.department,
      designation: employee.designation,
      employmentType: employee.employmentType,
      employmentStatus: employee.employmentStatus,
      joiningDate: employee.joiningDate,
      user: {
        id: employee.user.id,
        username: employee.user.username,
        displayName: employee.user.displayName,
        email: employee.user.email,
        accountStatus: employee.user.accountStatus,
        roles: employee.user.userRoles.map((ur) => ur.role.name),
      },
      createdAt: employee.createdAt,
    };
  }

  async updateEmployee(
    id: string,
    dto: UpdateEmployeeDto,
    caller: AuthenticatedUser,
  ) {
    if (!hasPermission(caller, 'employee.update', 'org')) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'You do not have permission to update employee work records',
      });
    }

    const orgId = caller.organizationId;

    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.employee.findUnique({
        where: { organizationId_id: { organizationId: orgId, id } },
        select: {
          id: true,
          userId: true,
          firstName: true,
          lastName: true,
          workEmail: true,
          phone: true,
          employmentType: true,
          employmentStatus: true,
          joiningDate: true,
          departmentId: true,
          designationId: true,
          user: {
            select: {
              email: true,
            },
          },
        },
      });

      if (!existing) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Employee record not found',
        });
      }

      let nextDepartmentId = existing.departmentId;
      let nextDesignationId = existing.designationId;

      if (dto.departmentId && dto.departmentId !== existing.departmentId) {
        const dept = await tx.department.findFirst({
          where: { id: dto.departmentId, organizationId: orgId, archivedAt: null },
          select: { id: true },
        });
        if (!dept) {
          throw new NotFoundException({
            code: 'NOT_FOUND',
            message: 'Department not found',
          });
        }
        nextDepartmentId = dept.id;
      }

      if (dto.designationId) {
        const desig = await tx.designation.findFirst({
          where: { id: dto.designationId, organizationId: orgId, archivedAt: null },
          select: { id: true },
        });
        if (!desig) {
          throw new NotFoundException({
            code: 'NOT_FOUND',
            message: 'Designation not found',
          });
        }
        nextDesignationId = desig.id;
      } else if (dto.designationTitle) {
        const existingDesig = await tx.designation.findFirst({
          where: {
            organizationId: orgId,
            title: { equals: dto.designationTitle, mode: 'insensitive' },
            archivedAt: null,
          },
          select: { id: true },
        });

        if (existingDesig) {
          nextDesignationId = existingDesig.id;
        } else {
          const createdDesig = await tx.designation.create({
            data: { organizationId: orgId, title: dto.designationTitle },
            select: { id: true },
          });
          nextDesignationId = createdDesig.id;
        }
      }

      const nextFirstName = dto.firstName ?? existing.firstName;
      const nextLastName = dto.lastName ?? existing.lastName;
      const nextWorkEmail = dto.workEmail
        ? dto.workEmail.trim().toLowerCase()
        : existing.workEmail;
      const nextPhone = dto.phone !== undefined ? dto.phone : existing.phone;
      const nextEmploymentType =
        (dto.employmentType as EmploymentType | undefined) ?? existing.employmentType;
      const nextEmploymentStatus =
        (dto.employmentStatus as EmploymentStatus | undefined) ?? existing.employmentStatus;
      const nextJoiningDate = dto.joiningDate
        ? new Date(`${dto.joiningDate}T00:00:00Z`)
        : existing.joiningDate;

      const existingWorkEmailLower = existing.workEmail?.trim().toLowerCase() ?? '';
      const existingUserEmailLower =
        (existing as { user?: { email?: string | null } }).user?.email
          ?.trim()
          .toLowerCase() ?? undefined;
      const normalizedNextWorkEmail = nextWorkEmail?.trim().toLowerCase() ?? '';
      const workEmailChanged =
        dto.workEmail !== undefined && normalizedNextWorkEmail !== existingWorkEmailLower;
      const shouldSyncUserEmail =
        Boolean(normalizedNextWorkEmail) &&
        (existingUserEmailLower !== undefined
          ? normalizedNextWorkEmail !== existingUserEmailLower
          : workEmailChanged);

      if (workEmailChanged || shouldSyncUserEmail) {
        const duplicateEmail = await tx.employee.findFirst({
          where: {
            organizationId: orgId,
            workEmail: { equals: normalizedNextWorkEmail, mode: 'insensitive' },
            id: { not: id },
          },
          select: { id: true },
        });
        if (duplicateEmail) {
          throw new ConflictException({
            code: 'CONFLICT',
            message: 'Another employee already uses this work email',
          });
        }

        if (tx.user?.findFirst) {
          const duplicateUserEmail = await tx.user.findFirst({
            where: {
              organizationId: orgId,
              email: { equals: normalizedNextWorkEmail, mode: 'insensitive' },
              id: { not: existing.userId },
            },
            select: { id: true },
          });
          if (duplicateUserEmail) {
            throw new ConflictException({
              code: 'CONFLICT',
              message: 'Another user account already uses this email address',
            });
          }
        }
      }

      await tx.employee.update({
        where: { organizationId_id: { organizationId: orgId, id } },
        data: {
          firstName: nextFirstName,
          lastName: nextLastName,
          workEmail: nextWorkEmail,
          phone: nextPhone,
          employmentType: nextEmploymentType,
          employmentStatus: nextEmploymentStatus,
          joiningDate: nextJoiningDate,
          departmentId: nextDepartmentId,
          designationId: nextDesignationId,
        },
      });

      const nameChanged =
        nextFirstName !== existing.firstName || nextLastName !== existing.lastName;
      if ((nameChanged || shouldSyncUserEmail) && tx.user?.update) {
        await tx.user.update({
          where: { id: existing.userId },
          data: {
            ...(nameChanged
              ? { displayName: `${nextFirstName} ${nextLastName}`.trim() }
              : {}),
            ...(shouldSyncUserEmail ? { email: normalizedNextWorkEmail } : {}),
          },
        });
      }

      if (nextEmploymentStatus === 'inactive' && existing.employmentStatus !== 'inactive') {
        const txWorkspace = tx as typeof tx & {
          remoteDesk?: { deleteMany?: (args: unknown) => Promise<{ count: number }> };
          avatarPreference?: { deleteMany?: (args: unknown) => Promise<{ count: number }> };
          workspaceMeta?: { upsert?: (args: unknown) => Promise<unknown> };
        };
        if (txWorkspace.remoteDesk?.deleteMany) {
          const deletedDesk = await txWorkspace.remoteDesk.deleteMany({
            where: { organizationId: orgId, employeeId: id },
          });
          if (deletedDesk.count > 0 && txWorkspace.workspaceMeta?.upsert) {
            await txWorkspace.workspaceMeta.upsert({
              where: { organizationId: orgId },
              create: { organizationId: orgId, workspaceVersion: 1 },
              update: { workspaceVersion: { increment: 1 } },
            });
          }
        }
        if (txWorkspace.avatarPreference?.deleteMany) {
          await txWorkspace.avatarPreference.deleteMany({
            where: { organizationId: orgId, employeeId: id },
          });
        }
      }

      const today = new Date();
      if (nextDepartmentId !== existing.departmentId) {
        await tx.employeeEmploymentHistory.create({
          data: {
            organizationId: orgId,
            employeeId: id,
            eventType: HistoryEventType.department_change,
            effectiveDate: today,
            oldValue: { departmentId: existing.departmentId },
            newValue: { departmentId: nextDepartmentId },
            reason: dto.reason ?? null,
            changedBy: caller.userId,
          },
        });
      }

      if (nextDesignationId !== existing.designationId) {
        await tx.employeeEmploymentHistory.create({
          data: {
            organizationId: orgId,
            employeeId: id,
            eventType: HistoryEventType.designation_change,
            effectiveDate: today,
            oldValue: { designationId: existing.designationId },
            newValue: { designationId: nextDesignationId },
            reason: dto.reason ?? null,
            changedBy: caller.userId,
          },
        });
      }

      await tx.auditLog.create({
        data: {
          organizationId: orgId,
          actorUserId: caller.userId,
          action: 'employee.updated',
          entityType: 'employee',
          entityId: id,
          metadata: {
            departmentChanged: nextDepartmentId !== existing.departmentId,
            designationChanged: nextDesignationId !== existing.designationId,
            workEmailChanged,
          },
        },
      });

      const deptChanged = nextDepartmentId !== existing.departmentId;
      const desigChanged = nextDesignationId !== existing.designationId;
      if ((deptChanged || desigChanged) && existing.userId !== caller.userId) {
        const changes: string[] = [];
        if (deptChanged) changes.push('department');
        if (desigChanged) changes.push('designation');
        await NotificationsService.emitNotifications(tx, {
          organizationId: orgId,
          excludeUserId: caller.userId,
          events: [
            {
              userId: existing.userId,
              type: 'employee.employment_updated',
              title: 'Employment assignment updated',
              body: `HR updated your ${changes.join(' and ')}.`,
              payload: {
                employeeId: id,
                departmentChanged: deptChanged,
                designationChanged: desigChanged,
                href: '/account/profile',
              },
              dedupeKey: `employee.employment_updated:${id}:${Date.now()}`,
            },
          ],
        });
      }
    });

    return this.getEmployeeById(id, caller);
  }

  async updateEmployeeAccountStatus(
    id: string,
    dto: UpdateEmployeeAccountStatusDto,
    caller: AuthenticatedUser,
  ) {
    const isSuperAdmin = caller.roles.includes('super_admin');
    const isHrOrAdmin =
      isSuperAdmin || caller.roles.includes('hr_manager');

    if (!isHrOrAdmin) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Only HR Managers or Super Admins can freeze or unfreeze employee accounts',
      });
    }

    const orgId = caller.organizationId;

    const statusNotificationTarget = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.employee.findUnique({
        where: { organizationId_id: { organizationId: orgId, id } },
        select: {
          id: true,
          userId: true,
          workEmail: true,
          firstName: true,
          lastName: true,
          user: {
            select: {
              id: true,
              email: true,
              displayName: true,
              accountStatus: true,
              userRoles: {
                include: { role: { select: { name: true } } },
              },
            },
          },
        },
      });

      if (!existing) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Employee record not found',
        });
      }

      if (dto.frozen && existing.userId === caller.userId) {
        throw new BadRequestException({
          code: 'SELF_FREEZE_NOT_ALLOWED',
          message: 'You cannot freeze your own account',
        });
      }

      const targetIsSuperAdmin = existing.user.userRoles.some(
        (ur) => ur.role.name === 'super_admin',
      );
      if (targetIsSuperAdmin && !isSuperAdmin) {
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message: 'Only Super Admins can change a Super Admin account status',
        });
      }

      const nextAccountStatus = dto.frozen ? 'suspended' : 'active';

      await tx.user.update({
        where: { id: existing.userId },
        data: { accountStatus: nextAccountStatus },
      });

      if (dto.frozen) {
        await tx.userSession.updateMany({
          where: {
            organizationId: orgId,
            userId: existing.userId,
            revokedAt: null,
          },
          data: {
            revokedAt: new Date(),
            revokedReason: 'admin_revoke',
          },
        });

        const txWorkspace = tx as typeof tx & {
          remoteDesk?: { deleteMany?: (args: unknown) => Promise<{ count: number }> };
          workspaceMeta?: { upsert?: (args: unknown) => Promise<unknown> };
        };
        if (txWorkspace.remoteDesk?.deleteMany) {
          const deletedDesk = await txWorkspace.remoteDesk.deleteMany({
            where: { organizationId: orgId, employeeId: id },
          });
          if (deletedDesk.count > 0 && txWorkspace.workspaceMeta?.upsert) {
            await txWorkspace.workspaceMeta.upsert({
              where: { organizationId: orgId },
              create: { organizationId: orgId, workspaceVersion: 1 },
              update: { workspaceVersion: { increment: 1 } },
            });
          }
        }
      }

      await tx.auditLog.create({
        data: {
          organizationId: orgId,
          actorUserId: caller.userId,
          action: dto.frozen ? 'employee.account_frozen' : 'employee.account_unfrozen',
          entityType: 'employee',
          entityId: id,
          metadata: {
            targetUserId: existing.userId,
            accountStatus: nextAccountStatus,
            reason: dto.reason ?? null,
          },
        },
      });

      await NotificationsService.emitNotifications(tx, {
        organizationId: orgId,
        events: [
          {
            userId: existing.userId,
            type: 'user.account_status_changed',
            title:
              nextAccountStatus === 'suspended'
                ? 'Account status updated: Suspended'
                : 'Account status updated: Active',
            body: dto.reason ?? null,
            payload: {
              employeeId: id,
              accountStatus: nextAccountStatus,
              href: '/account/profile',
            },
            dedupeKey: `user.account_status_changed:${existing.userId}:${Date.now()}`,
          },
        ],
      });

      return {
        email: existing.user.email ?? existing.workEmail,
        recipientName:
          existing.user.displayName ??
          (`${existing.firstName ?? ''} ${existing.lastName ?? ''}`.trim() || null),
        accountStatus: nextAccountStatus,
      };
    });

    if (
      statusNotificationTarget?.email &&
      typeof this.mailService?.sendAccountStatusChangedEmail === 'function'
    ) {
      await runInBackground('Account status email', () =>
        this.mailService.sendAccountStatusChangedEmail({
          to: statusNotificationTarget.email,
          recipientName: statusNotificationTarget.recipientName,
          accountStatus: statusNotificationTarget.accountStatus,
          reason: dto.reason ?? null,
        }),
      );
    }

    return this.getEmployeeById(id, caller);
  }
}

