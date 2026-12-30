import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;

/** One link change at a time per organization, so two people cannot close a loop together. */
export async function lockTaskLinks(tx: Tx, organizationId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`task-links:${organizationId}`}))`;
}

/** Call after lockTaskLinks, in the same transaction. */
export async function assertNoTaskLoop(
  tx: Tx,
  organizationId: string,
  blockerId: string,
  blockedId: string,
): Promise<void> {
  const loop =
    blockerId === blockedId ||
    (
      await tx.$queryRaw<unknown[]>`
        WITH RECURSIVE after_blocked AS (
          SELECT ${blockedId}::uuid AS id
          UNION
          SELECT d.blocked_task_id
          FROM task_dependencies d
          JOIN after_blocked a ON a.id = d.blocker_task_id
          WHERE d.organization_id = ${organizationId}::uuid
        )
        SELECT 1 FROM after_blocked WHERE id = ${blockerId}::uuid`
    ).length > 0;
  if (loop) {
    throw new ConflictException({
      code: 'DEPENDENCY_LOOP',
      message: 'This link would make the tickets wait for each other in a loop',
    });
  }
}
