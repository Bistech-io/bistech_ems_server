import type { Prisma } from '@prisma/client';
import { NotificationsService } from '../notifications/notifications.service.js';
import { isWholeProjectInScope, type TicketScope } from './ticket-scope.js';

type Tx = Prisma.TransactionClient;

export interface FinishedProject {
  id: string;
  key: string;
  name: string;
  /** False: this person cannot hand the project over, so its department head was notified. */
  canHandOver: boolean;
}

/** Reopening or adding a ticket means the project is no longer handed over (FSD 2.13). */
export async function cancelHandover(tx: Tx, organizationId: string, projectId: string) {
  await tx.project.updateMany({
    where: { organizationId, id: projectId, handedOverAt: { not: null } },
    data: { handedOverTo: null, handoverNote: null, handedOverBy: null, handedOverAt: null },
  });
}

/** Tickets that still have to be finished or cancelled. */
export function countOpenTickets(tx: Tx, organizationId: string, projectId: string) {
  return tx.task.count({
    where: { organizationId, projectId, status: 'active', workflowStatus: { not: 'done' } },
  });
}

/**
 * Call after a ticket closes. When it was the last one, returns the project so the app can ask
 * to hand it over. Someone who may not do that passes the question on to the department head.
 */
export async function checkProjectFinished(
  tx: Tx,
  organizationId: string,
  scope: TicketScope,
  projectId: string | null | undefined,
): Promise<FinishedProject | null> {
  if (!projectId) return null;
  // Two people closing the last two tickets at once: the second one waits here and sees both.
  await tx.$queryRaw`
    SELECT id FROM projects
    WHERE id = ${projectId}::uuid AND organization_id = ${organizationId}::uuid
    FOR UPDATE`;
  if ((await countOpenTickets(tx, organizationId, projectId)) > 0) return null;
  const project = await tx.project.findUnique({
    where: { organizationId_id: { organizationId, id: projectId } },
    select: {
      id: true,
      key: true,
      name: true,
      createdBy: true,
      departmentId: true,
      handedOverAt: true,
      department: { select: { headEmployee: { select: { userId: true } } } },
    },
  });
  if (!project || project.handedOverAt) return null;

  const canHandOver = isWholeProjectInScope(scope, project);
  if (!canHandOver) {
    await NotificationsService.emitNotifications(tx, {
      organizationId,
      excludeUserId: scope.userId,
      events: [
        {
          userId: project.department.headEmployee?.userId ?? project.createdBy,
          type: 'task.project_finished',
          title: `${project.name} is ready to hand over`,
          body: 'All its tickets are closed.',
          payload: { projectId, href: `/tasks?projectId=${projectId}` },
          dedupeKey: `task.project_finished:${projectId}:${Date.now()}`,
        },
      ],
    });
  }
  return { id: project.id, key: project.key, name: project.name, canHandOver };
}
