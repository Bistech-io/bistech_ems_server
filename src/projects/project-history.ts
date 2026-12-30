import type { Prisma } from '@prisma/client';

/** The compact record of a finished project (FSD 2.13). Empty fields are left out. */
export interface HistoryPerson {
  /** Employee code */
  code: string;
  status: string;
  startedAt?: string;
  submittedAt?: string;
  completedAt?: string;
}

export interface HistoryTicket {
  ref: string;
  title: string;
  phase: string;
  department: { id: string; name: string };
  status: string;
  priority: string;
  createdBy: string;
  createdAt: string;
  dueDate?: string;
  description?: string;
  requiresReview?: boolean;
  cancelReason?: string;
  people?: HistoryPerson[];
  waitsFor?: string[];
  checklist?: Array<{ title: string; description?: string; done?: boolean }>;
  submissions?: Array<{
    code: string;
    by: string;
    version: number;
    note: string;
    links?: string[];
    status: string;
    at: string;
    reviewedBy?: string;
    reviewedAt?: string;
    reviewNote?: string;
  }>;
  comments?: Array<{ by: string; body: string; at: string }>;
  moves?: Array<{ code?: string; from?: string; to: string; by?: string; at: string }>;
}

export interface HistoryData {
  version: 1;
  project: {
    description?: string;
    phases: string[];
    createdBy: string;
    createdAt: string;
  };
  handover: { note?: string; by: string };
  /** Names once, by employee code and by user id. */
  employees: Record<string, string>;
  users: Record<string, string>;
  tickets: HistoryTicket[];
}

const PERSON = { select: { id: true, displayName: true } } as const;

export const HISTORY_PROJECT_INCLUDE = {
  creator: PERSON,
  handedOverByUser: PERSON,
  phases: { orderBy: { position: 'asc' }, select: { name: true } },
} satisfies Prisma.ProjectInclude;

export const HISTORY_TASK_INCLUDE = {
  phase: { select: { name: true } },
  department: { select: { id: true, name: true } },
  creator: PERSON,
  waitsFor: { select: { blocker: { select: { ref: true, title: true } } } },
  subTasks: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  comments: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { author: PERSON } },
  statusEvents: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { actor: PERSON } },
  assignments: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: {
      employee: { select: { employeeCode: true, firstName: true, lastName: true } },
      submissions: {
        orderBy: { version: 'asc' },
        include: { submitter: PERSON, reviewer: PERSON },
      },
      statusEvents: {
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        include: { actor: PERSON },
      },
    },
  },
} satisfies Prisma.TaskInclude;

type ProjectRow = Prisma.ProjectGetPayload<{ include: typeof HISTORY_PROJECT_INCLUDE }>;
type TaskRow = Prisma.TaskGetPayload<{ include: typeof HISTORY_TASK_INCLUDE }>;

const iso = (date: Date | null) => date?.toISOString();
const list = <T>(items: T[]) => (items.length > 0 ? items : undefined);

export function buildHistoryData(project: ProjectRow, tasks: TaskRow[]): HistoryData {
  const employees: Record<string, string> = {};
  const users: Record<string, string> = {};
  const user = (person: { id: string; displayName: string }) => {
    users[person.id] = person.displayName;
    return person.id;
  };
  const userOrNone = (person: { id: string; displayName: string } | null) =>
    person ? user(person) : undefined;

  const tickets = tasks.map((task): HistoryTicket => {
    const moves = [
      ...task.statusEvents.filter((e) => e.assignmentId === null).map((e) => ({ e, code: undefined })),
      ...task.assignments.flatMap((a) =>
        a.statusEvents.map((e) => ({ e, code: a.employee.employeeCode })),
      ),
    ].sort((a, b) => a.e.createdAt.getTime() - b.e.createdAt.getTime());

    return {
      ref: task.ref!,
      title: task.title,
      phase: task.phase!.name,
      department: task.department,
      status: task.workflowStatus,
      priority: task.priority,
      createdBy: user(task.creator),
      createdAt: task.createdAt.toISOString(),
      dueDate: iso(task.dueDate)?.slice(0, 10),
      description: task.description || undefined,
      requiresReview: task.requiresReview || undefined,
      cancelReason: task.cancelReason || undefined,
      people: list(
        task.assignments.map((a) => {
          const { employeeCode, firstName, lastName } = a.employee;
          employees[employeeCode] = `${firstName} ${lastName}`.trim();
          return {
            code: employeeCode,
            status: a.status,
            startedAt: iso(a.startedAt),
            submittedAt: iso(a.submittedAt),
            completedAt: iso(a.completedAt),
          };
        }),
      ),
      waitsFor: list(task.waitsFor.map((d) => d.blocker.ref ?? d.blocker.title)),
      checklist: list(
        task.subTasks.map((s) => ({
          title: s.title,
          description: s.description || undefined,
          done: s.status === 'COMPLETED' || undefined,
        })),
      ),
      submissions: list(
        task.assignments.flatMap((a) =>
          a.submissions.map((s) => ({
            code: a.employee.employeeCode,
            by: user(s.submitter),
            version: s.version,
            note: s.note,
            links: list(Array.isArray(s.links) ? (s.links as string[]) : []),
            status: s.reviewStatus,
            at: s.submittedAt.toISOString(),
            reviewedBy: userOrNone(s.reviewer),
            reviewedAt: iso(s.reviewedAt),
            reviewNote: s.reviewNote || undefined,
          })),
        ),
      ),
      comments: list(
        task.comments.map((c) => ({
          by: user(c.author),
          body: c.body,
          at: c.createdAt.toISOString(),
        })),
      ),
      moves: list(
        moves.map(({ e, code }) => ({
          code,
          from: e.fromStatus ?? undefined,
          to: e.toStatus,
          by: userOrNone(e.actor),
          at: e.createdAt.toISOString(),
        })),
      ),
    };
  });

  return {
    version: 1,
    project: {
      description: project.description || undefined,
      phases: project.phases.map((p) => p.name),
      createdBy: user(project.creator),
      createdAt: project.createdAt.toISOString(),
    },
    handover: { note: project.handoverNote || undefined, by: user(project.handedOverByUser!) },
    employees,
    users,
    tickets,
  };
}
