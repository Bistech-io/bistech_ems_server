import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth.guard.js';
import { hasPermission } from '../auth/permission.utils.js';
import { PrismaService } from '../database/prisma.service.js';
import { computePercentDone } from '../tasks/task-percent.util.js';
import { TaskGraphService } from '../tasks/task-graph.service.js';
import { isWholeProjectInScope } from '../tasks/ticket-scope.js';
import type { UpdateProjectDto } from './dto/project.dto.js';

@Injectable()
export class ProjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly graphService: TaskGraphService,
  ) {}

  async listProjects(caller: AuthenticatedUser) {
    if (!hasPermission(caller, 'task.board.org', 'org')) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'You do not have permission to view projects',
      });
    }
    const [scope, projects] = await Promise.all([
      this.graphService.getScope(caller),
      this.prisma.project.findMany({
        where: { organizationId: caller.organizationId },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        include: {
          department: { select: { id: true, name: true } },
          creator: { select: { id: true, displayName: true } },
          phases: { orderBy: { position: 'asc' }, select: { id: true, name: true } },
          tasks: {
            where: { status: 'active' },
            select: { workflowStatus: true, subTasks: { select: { status: true } } },
          },
        },
      }),
    ]);

    return projects.map((p) => {
      const total = p.tasks.length;
      const percentSum = p.tasks.reduce(
        (sum, t) => sum + computePercentDone(t.workflowStatus, t.subTasks),
        0,
      );
      return {
        id: p.id,
        key: p.key,
        name: p.name,
        description: p.description,
        department: p.department,
        creator: p.creator,
        phases: p.phases,
        progress: {
          done: p.tasks.filter((t) => t.workflowStatus === 'done').length,
          total,
          percent: total === 0 ? 0 : Math.round(percentSum / total),
        },
        handover: p.handedOverAt
          ? { to: p.handedOverTo, note: p.handoverNote, at: p.handedOverAt.toISOString() }
          : null,
        canEdit: isWholeProjectInScope(scope, p),
        createdAt: p.createdAt.toISOString(),
      };
    });
  }

  async updateProject(projectId: string, dto: UpdateProjectDto, caller: AuthenticatedUser) {
    const organizationId = caller.organizationId;
    const scope = await this.graphService.getScope(caller);

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT id FROM projects
        WHERE id = ${projectId}::uuid AND organization_id = ${organizationId}::uuid
        FOR UPDATE`;
      const project = await tx.project.findUnique({
        where: { organizationId_id: { organizationId, id: projectId } },
        include: {
          phases: { include: { _count: { select: { tasks: true } } } },
        },
      });
      if (!project || !isWholeProjectInScope(scope, project)) {
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'Project not found' });
      }

      if (dto.phases) {
        const existing = new Map(project.phases.map((p) => [p.id, p]));
        const keptIds = dto.phases.flatMap((p) => (p.id ? [p.id] : []));
        if (keptIds.some((id) => !existing.has(id)) || new Set(keptIds).size !== keptIds.length) {
          throw new NotFoundException({ code: 'NOT_FOUND', message: 'Phase not found' });
        }
        const removed = project.phases.filter((p) => !keptIds.includes(p.id));
        const used = removed.find((p) => p._count.tasks > 0);
        if (used) {
          throw new ConflictException({
            code: 'CONFLICT',
            message: `The phase "${used.name}" still has tickets. Move or delete them first.`,
          });
        }
        await tx.projectPhase.deleteMany({
          where: { organizationId, id: { in: removed.map((p) => p.id) } },
        });
        // Names are unique per project, so park renamed ones first: A and B can then swap names.
        const renamed = dto.phases.filter((p) => p.id && existing.get(p.id)!.name !== p.name);
        for (const phase of renamed) {
          await tx.projectPhase.update({ where: { id: phase.id }, data: { name: phase.id! } });
        }
        for (const [position, phase] of dto.phases.entries()) {
          if (phase.id) {
            await tx.projectPhase.update({
              where: { id: phase.id },
              data: { name: phase.name, position },
            });
          } else {
            await tx.projectPhase.create({
              data: { organizationId, projectId, name: phase.name, position },
            });
          }
        }
      }

      const updated = await tx.project.update({
        where: { organizationId_id: { organizationId, id: projectId } },
        data: { name: dto.name },
        include: { phases: { orderBy: { position: 'asc' }, select: { id: true, name: true } } },
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          actorUserId: caller.userId,
          action: 'project.updated',
          entityType: 'project',
          entityId: projectId,
          metadata: { updatedFields: Object.keys(dto) },
        },
      });
      return { id: updated.id, key: updated.key, name: updated.name, phases: updated.phases };
    });
  }
}
